import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AppleCalendarService, type AppleCalendarPort } from '../src/assistant/apple-calendar';
import { googleCalendar, googleEventPayload, type GoogleCredential } from '../src/main/google-calendar';
import { googleAuthorizationUrl, googleCalendarScopes, parseGoogleDesktopClient, readGoogleCallback } from '../src/main/google-calendar-oauth';
import type { ConfirmedCalendarTarget } from '../src/shared/apple-calendar';

const client = { id: 'mock-desktop.apps.googleusercontent.com', secret: 'synthetic-desktop-value' };
const redirect = 'http://127.0.0.1:42519/oauth2callback';
const account = 'synthetic-subject', email = 'person@example.test';
const target: ConfirmedCalendarTarget = { provider: 'google', confirmedByUser: true, id: 'owned@example.test',
  sourceId: account, source: email, name: '가상 일정' };
const timed = { kind: 'timed', title: '가상 회의', at: Date.parse('2026-11-22T05:00:00Z'), timeZone: 'Asia/Seoul' } as const;
const allDay = { kind: 'all-day', date: '2026-12-31', title: '가상 할 일' } as const;

function mock() {
  let credential: GoogleCredential | null = null, authCount = 0, now = 1_000;
  let metadata = 200, insert = 200, lookup = 404, refresh = 200, secure = true, configured = true, markerMatches = true;
  let rejectAuth = false;
  let holdWrite: Promise<void> | undefined;
  const calls: { method: string; path: string; url: URL; body?: Record<string, unknown> }[] = [];
  let event: ReturnType<typeof googleEventPayload> | undefined;
  const request: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const method = options?.method ?? 'GET';
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) as Record<string, unknown> : undefined;
    calls.push({ method, path: url.pathname, url, body });
    assert.equal(options?.redirect, 'error');
    if (url.hostname === 'oauth2.googleapis.com') {
      const form = options!.body as URLSearchParams;
      const isRefresh = form.get('grant_type') === 'refresh_token';
      assert.equal(form.get('client_id'), client.id);
      if (isRefresh && refresh !== 200) return Response.json({ error: 'invalid_grant' }, { status: refresh });
      if (!isRefresh) assert.equal(form.get('redirect_uri'), redirect);
      return Response.json({ access_token: 'mock-access', expires_in: 3600, scope: googleCalendarScopes.join(' '),
        ...(!isRefresh ? { refresh_token: 'mock-refresh' } : {}) });
    }
    assert.equal((options!.headers as Record<string, string>).Authorization, 'Bearer mock-access');
    if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ sub: account, email, email_verified: true });
    if (url.pathname.endsWith('/calendarList')) {
      assert.equal(url.searchParams.get('minAccessRole'), 'owner');
      if (!url.searchParams.has('pageToken'))
        return Response.json({ items: [{ id: 'writer', summary: '다른 사람', accessRole: 'writer' }], nextPageToken: 'next' });
      return Response.json({ items: [{ id: target.id, summary: target.name, accessRole: 'owner' }] });
    }
    if (url.pathname.includes('/calendarList/')) return Response.json(
      { id: target.id, accessRole: 'owner' }, { status: metadata });
    if (method === 'POST') {
      event = body as typeof event;
      if (insert === -1) throw new Error('simulated lost response');
      return Response.json({ id: event?.id }, { status: insert });
    }
    const id = url.pathname.split('/').at(-1);
    return Response.json({ id, extendedProperties: { private: { jarvisPetRequest: markerMatches ? id : 'foreign-id' } } }, { status: lookup });
  };
  const dependencies = {
    client: () => configured ? client : null,
    credentials: {
      available: () => secure,
      read: () => credential,
      write: async (value: GoogleCredential, abort?: AbortSignal) => {
        if (holdWrite) await holdWrite;
        abort?.throwIfAborted();
        credential = value;
      },
      clear: () => { credential = null; },
    },
    authorize: async (_client: unknown, signal: AbortSignal) => {
      authCount++;
      signal.throwIfAborted();
      if (rejectAuth) throw new Error('cancelled');
      return { code: 'synthetic-code', verifier: 'synthetic-verifier', redirect };
    },
    request,
    now: () => now,
  };
  return {
    port: () => googleCalendar(dependencies), calls,
    get credential() { return credential; }, get authorizations() { return authCount; },
    get event() { return event; },
    configure(value: boolean) { configured = value; },
    secure(value: boolean) { secure = value; },
    reject(value: boolean) { rejectAuth = value; },
    expire() { now += 3_700_000; },
    holdCredentials() {
      let release!: () => void;
      holdWrite = new Promise<void>(resolve => { release = resolve; });
      return () => { holdWrite = undefined; release(); };
    },
    status(value: { metadata?: number; insert?: number; lookup?: number; refresh?: number; markerMatches?: boolean }) {
      metadata = value.metadata ?? metadata; insert = value.insert ?? insert;
      lookup = value.lookup ?? lookup; refresh = value.refresh ?? refresh; markerMatches = value.markerMatches ?? markerMatches;
    },
  };
}

const signal = () => new AbortController().signal;
const save = (port: AppleCalendarPort, checkOnly = false, destination = target) =>
  port.save({ key: 'schedule-synthetic', target: destination, event: timed }, checkOnly);
async function confirm(port: AppleCalendarPort) {
  const { confirmedByUser: _consent, ...candidate } = target;
  assert.deepEqual(await port.list(true, signal()), [candidate]);
  assert.equal(await port.confirm?.(target, signal()), true);
  port.discard?.();
}

test('desktop OAuth uses the fixed Google origin, PKCE, an explicit account choice and a state-bound loopback callback', () => {
  assert.deepEqual(parseGoogleDesktopClient({ installed: { client_id: client.id, client_secret: client.secret } }), client);
  assert.equal(parseGoogleDesktopClient({ web: { client_id: client.id } }), null);
  const params = new URL(googleAuthorizationUrl(client, redirect, 'a'.repeat(64), 'expected'));
  assert.equal(params.origin, 'https://accounts.google.com');
  assert.equal(params.searchParams.get('code_challenge_method'), 'S256');
  assert.notEqual(params.searchParams.get('code_challenge'), 'a'.repeat(64));
  assert.equal(params.searchParams.get('redirect_uri'), redirect);
  assert.ok(params.searchParams.get('prompt')?.includes('select_account'));
  assert.equal(params.searchParams.has('client_secret'), false);
  assert.equal(readGoogleCallback('/oauth2callback?state=expected&code=ok', redirect, 'expected'), 'ok');
  assert.equal(readGoogleCallback('/oauth2callback?state=other&code=ok', redirect, 'expected'), null);
  assert.equal(readGoogleCallback('/oauth2callback?state=expected&state=expected&code=ok', redirect, 'expected'), null);
  assert.equal(readGoogleCallback('/oauth2callback?state=expected&error=access_denied', redirect, 'expected'), false);
  assert.equal(readGoogleCallback('/favicon.ico?state=expected&code=ok', redirect, 'expected'), null);
});

test('Google configuration, secure storage and cancelled listing do not persist credentials', async () => {
  const f = mock(), port = f.port();
  f.configure(false);
  assert.match(JSON.stringify(await port.list(true, signal())), /설정 파일/);
  f.configure(true); f.secure(false);
  assert.match(JSON.stringify(await port.list(true, signal())), /보안 저장소/);
  assert.equal(f.authorizations, 0);
  f.secure(true); f.reject(true);
  await port.list(true, signal());
  assert.deepEqual(f.calls, []);
  f.reject(false);
  await port.list(true, signal());
  assert.equal(f.credential, null);
  assert.equal(await port.confirm?.({ ...target, sourceId: 'different' }, signal()), false);
  port.discard?.();
  assert.equal(await port.confirm?.(target, signal()), false);
  assert.equal(f.credential, null);
});

test('Google stores only the confirmed account, can refresh after restart and clears the credential on disconnect', async () => {
  const f = mock();
  const port = f.port();
  await confirm(port);
  assert.equal(f.credential?.subject, account);
  assert.equal('access' in f.credential!, false);
  await save(port);
  f.expire();
  const afterRestart = f.port();
  assert.equal(await save(afterRestart), 'saved');
  assert.equal(f.calls.filter(c => c.url.hostname === 'oauth2.googleapis.com').length, 2);
  assert.equal(await save(afterRestart, false, { ...target, sourceId: 'other' }), 'authentication');
  afterRestart.clear?.();
  assert.equal(f.credential, null);
  assert.equal(await save(afterRestart), 'authentication');
});

test('Google submission uses exact owned calendar, deterministic ID, no invitations and no existing-event read on the first write', async () => {
  const f = mock(), port = f.port();
  await confirm(port);
  assert.equal(await save(port), 'saved');
  assert.match(f.event!.id, /^[0-9a-f]{64}$/);
  assert.equal(f.event!.summary, timed.title);
  assert.deepEqual(f.event!.start, { dateTime: '2026-11-22T05:00:00.000Z', timeZone: 'Asia/Seoul' });
  assert.deepEqual(f.event!.end, { dateTime: '2026-11-22T05:01:00.000Z', timeZone: 'Asia/Seoul' });
  assert.deepEqual(googleEventPayload('task', account, target.id, allDay).end, { date: '2027-01-01' });
  const writes = f.calls.filter(c => c.path.includes('/events'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, '/calendar/v3/calendars/owned%40example.test/events');
  assert.equal(writes[0].url.searchParams.get('sendUpdates'), 'none');
  f.status({ metadata: 404 });
  assert.equal(await save(port), 'missing');
  assert.equal(f.calls.filter(c => c.path.includes('/events')).length, 1);
});

test('Google rejects an expired grant, keeps lost writes in lookup-only mode, and verifies conflict ownership', async () => {
  const f = mock(), port = f.port();
  await confirm(port);
  f.status({ insert: -1 });
  assert.equal(await save(port), 'uncertain');
  f.status({ lookup: 404 });
  assert.equal(await save(port, true), 'uncertain');
  f.status({ lookup: 200 });
  assert.equal(await save(port, true), 'saved');
  assert.equal(f.calls.filter(c => c.method === 'POST' && c.path.includes('/events')).length, 1);
  f.status({ insert: 409, markerMatches: false });
  assert.equal(await save(port), 'uncertain');
  f.status({ markerMatches: true });
  assert.equal(await save(port), 'saved');
  f.expire(); f.status({ refresh: 400 });
  assert.equal(await save(port), 'authentication');
});

test('one provider and exact destination at a time; late choice cannot persist and Windows rejects iCloud', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-google-calendar-'));
  const f = mock(), port = f.port();
  const service = new AppleCalendarService(dir, { google: port }, () => true);
  t.after(() => { service.dispose(); rmSync(dir, { recursive: true, force: true }); });
  assert.deepEqual(service.state().providers, ['google']);
  assert.ok('message' in await service.connect('icloud'));
  assert.equal(f.authorizations, 0);
  const opened = await service.connect('google');
  assert.ok('token' in opened);
  assert.equal(await service.select(opened.token, 0, false), false);
  assert.equal(f.credential, null);
  service.doneChoosing();
  assert.equal(await service.select(opened.token, 0, true), false);
  const reopened = await service.connect('google');
  assert.ok('token' in reopened);
  assert.equal(await service.select(reopened.token, 0, true), true);
  const seen = service.selection();
  assert.ok(seen);
  const offer = service.offerTask('task-synthetic', allDay, seen);
  assert.ok(offer?.calendarOffer);
  assert.equal(f.event, undefined);
  await service.answer(offer.calendarOffer, true);
  assert.deepEqual(f.event!.start, { date: allDay.date });
  assert.ok(service.offerTask('another-task', allDay, seen)?.calendarOffer);
  const apple: AppleCalendarPort = { list: async () => [{ ...target, provider: 'icloud' }], save: async () => 'saved' };
  const mac = new AppleCalendarService(dir, { icloud: apple, google: f.port() }, () => true);
  try {
    assert.deepEqual(mac.state().providers, ['icloud', 'google']);
    const replacement = await mac.connect('icloud');
    assert.ok('token' in replacement);
    assert.equal(f.credential, null);
    assert.equal(await mac.select(replacement.token, 0, true), true);
    assert.equal((await mac.saveTimed('proposed-in-google', timed, seen, () => ({ ok: true, message: 'unexpected' }))).calendarReconfirm, true);
  } finally { mac.dispose(); }
});

test('closing the picker while its secure write is pending cancels target and credential persistence', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-google-cancel-'));
  const f = mock(), port = f.port();
  const service = new AppleCalendarService(dir, { google: port }, () => true);
  t.after(() => { service.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const opened = await service.connect('google');
  assert.ok('token' in opened);
  const release = f.holdCredentials();
  const selecting = service.select(opened.token, 0, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  service.closePrompt();
  release();
  assert.equal(await selecting, false);
  assert.equal(f.credential, null);
  assert.equal(service.selection(), null);
});
