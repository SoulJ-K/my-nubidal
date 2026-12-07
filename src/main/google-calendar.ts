import { createHash } from 'node:crypto';
import type { AppleCalendarPort } from '../assistant/apple-calendar';
import type { CalendarEvent, CalendarTarget } from '../shared/apple-calendar';
import { googleCalendarScopes, type GoogleAuthorize, type GoogleDesktopClient } from './google-calendar-oauth';

export interface GoogleCredential {
  clientId: string;
  subject: string;
  email: string;
  refresh: string;
}
export interface GoogleCredentialStore {
  available(): boolean | Promise<boolean>;
  read(): GoogleCredential | null | Promise<GoogleCredential | null>;
  write(credential: GoogleCredential, signal?: AbortSignal): void | Promise<void>;
  clear(): void;
}
interface GoogleSession extends GoogleCredential { access: string; expiresAt: number }
interface Dependencies {
  client(): GoogleDesktopClient | null;
  credentials: GoogleCredentialStore;
  authorize: GoogleAuthorize;
  request?: typeof fetch;
  now?: () => number;
}

const calendarApi = 'https://www.googleapis.com/calendar/v3';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const userInfoUrl = 'https://openidconnect.googleapis.com/v1/userinfo';
const needLogin = { message: 'Google 캘린더를 사용하려면 로그인하고 필요한 권한을 허용해 주세요.' };
const unavailable = { message: 'Google 캘린더에 연결하지 못했어요. 설정과 연결 상태를 확인하고 다시 시도해 주세요.' };
const isMissing = (status: number) => status === 404 || status === 410;
const record = async (response: Response): Promise<Record<string, unknown>> => {
  const data: unknown = await response.json();
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
};

export function googleEventPayload(key: string, account: string, calendarId: string, event: CalendarEvent) {
  // Hex is within Google's base32hex event ID alphabet. The private marker verifies an ID collision.
  const id = createHash('sha256').update(JSON.stringify([account, calendarId, key])).digest('hex');
  const date = (at: number, timeZone: string) => ({ dateTime: new Date(at).toISOString(), timeZone });
  const period = event.kind === 'all-day'
    ? { start: { date: event.date }, end: { date: new Date(Date.parse(event.date) + 86_400_000).toISOString().slice(0, 10) } }
    : { start: date(event.at, event.timeZone), end: date(event.at + 60_000, event.timeZone) };
  return { id, summary: event.title, ...period, extendedProperties: { private: { jarvisPetRequest: id } } };
}

export function googleCalendar(deps: Dependencies): AppleCalendarPort {
  let pending: GoogleSession | undefined;
  let session: GoogleSession | undefined;
  const request = deps.request ?? fetch;
  const now = deps.now ?? Date.now;
  const call = (url: string, options: RequestInit = {}, parent?: AbortSignal) => {
    const timeout = AbortSignal.timeout(12_000);
    return request(url, { ...options, redirect: 'error', signal: parent ? AbortSignal.any([timeout, parent]) : timeout });
  };
  const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function exchange(client: GoogleDesktopClient, form: Record<string, string>, signal?: AbortSignal) {
    const body = new URLSearchParams({ ...form, client_id: client.id, ...(client.secret ? { client_secret: client.secret } : {}) });
    const response = await call(tokenUrl, { method: 'POST', body }, signal);
    const data = await record(response);
    if (!response.ok) return response.status === 400 && data.error === 'invalid_grant' ? 'authentication' : 'retry';
    if (typeof data.access_token !== 'string' || !data.access_token || typeof data.expires_in !== 'number' || data.expires_in <= 0)
      return 'authentication';
    if (typeof data.scope === 'string') {
      const scopes = data.scope.split(/\s+/);
      if (!googleCalendarScopes.every(scope => scopes.includes(scope) ||
        (scope === 'email' && scopes.includes('https://www.googleapis.com/auth/userinfo.email')))) return 'authentication';
    }
    return { access: data.access_token, expiresAt: now() + data.expires_in * 1000,
      refresh: typeof data.refresh_token === 'string' ? data.refresh_token : undefined };
  }

  async function refresh(client: GoogleDesktopClient, credential: GoogleCredential) {
    const token = await exchange(client, { grant_type: 'refresh_token', refresh_token: credential.refresh });
    if (typeof token === 'string') return token;
    const updated = { ...credential, refresh: token.refresh ?? credential.refresh };
    if (token.refresh && token.refresh !== credential.refresh) await deps.credentials.write(updated);
    return session = { ...updated, access: token.access, expiresAt: token.expiresAt };
  }

  async function candidates(current: GoogleSession, signal: AbortSignal): Promise<CalendarTarget[] | { message: string }> {
    const calendars = new Map<string, CalendarTarget>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const params = new URLSearchParams({ minAccessRole: 'owner', fields: 'nextPageToken,items(id,summary,summaryOverride,accessRole,deleted,hidden)' });
      if (cursor) params.set('pageToken', cursor);
      const response = await call(`${calendarApi}/users/me/calendarList?${params}`, { headers: authHeaders(current.access) }, signal);
      if (!response.ok) return response.status === 401 || response.status === 403 ? needLogin : unavailable;
      const page = await record(response);
      for (const item of Array.isArray(page.items) ? page.items : []) {
        if (!item || item.accessRole !== 'owner' || item.deleted || item.hidden || typeof item.id !== 'string') continue;
        const name: unknown = item.summaryOverride || item.summary;
        if (typeof name === 'string' && name) calendars.set(item.id,
          { provider: 'google', id: item.id, sourceId: current.subject, name, source: current.email });
      }
      cursor = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
      if (cursor && (seen.has(cursor) || seen.size >= 100)) return unavailable;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return [...calendars.values()];
  }

  return {
    async list(ask, signal) {
      try {
        if (!await deps.credentials.available()) return { message: '운영체제의 보안 저장소를 사용할 수 없어 Google 계정을 연결하지 않았어요.' };
        const client = deps.client();
        if (!client) return { message: 'Google 데스크톱 인증 설정 파일이 필요해요. 앱 자료 폴더의 google-calendar-oauth.json을 확인해 주세요.' };
        if (ask) {
          signal.throwIfAborted();
          const proof = await deps.authorize(client, signal);
          signal.throwIfAborted();
          const token = await exchange(client, { grant_type: 'authorization_code', code: proof.code, redirect_uri: proof.redirect,
            code_verifier: proof.verifier }, signal);
          if (typeof token === 'string' || !token.refresh) return needLogin;
          const profile = await call(userInfoUrl, { headers: authHeaders(token.access) }, signal);
          if (!profile.ok) return needLogin;
          const user = await record(profile);
          if (typeof user.sub !== 'string' || !user.sub || typeof user.email !== 'string' || !user.email || user.email_verified !== true) return needLogin;
          signal.throwIfAborted();
          pending = { clientId: client.id, subject: user.sub, email: user.email, refresh: token.refresh,
            access: token.access, expiresAt: token.expiresAt };
        }
        if (!pending || pending.clientId !== client.id || pending.expiresAt <= now()) return needLogin;
        return await candidates(pending, signal);
      } catch { return signal.aborted ? { message: 'Google 캘린더 연결을 닫았어요.' } : unavailable; }
    },
    async confirm(target, signal) {
      const chosen = pending;
      if (signal.aborted || target.provider !== 'google' || !chosen || target.sourceId !== chosen.subject || chosen.expiresAt <= now()) return false;
      const { clientId, subject, email, refresh } = chosen;
      try { await deps.credentials.write({ clientId, subject, email, refresh }, signal); }
      catch { return false; }
      if (signal.aborted || pending !== chosen) return false;
      session = chosen;
      return true;
    },
    discard() { pending = undefined; },
    clear() { session = undefined; pending = undefined; deps.credentials.clear(); },
    async save({ key, target, event }, checkOnly) {
      let attempted = false;
      try {
        if (target.provider !== 'google' || target.confirmedByUser !== true) return 'unconfirmed';
        const credential = await deps.credentials.read(), client = deps.client();
        if (!client || !credential || credential.clientId !== client.id || credential.subject !== target.sourceId) return 'authentication';
        let current: GoogleSession | 'authentication' | 'retry' =
          session?.subject === credential.subject && session.clientId === client.id && session.expiresAt > now() + 30_000
            ? session : await refresh(client, credential);
        if (typeof current === 'string') return current;
        const id = encodeURIComponent(target.id);
        const metadata = `${calendarApi}/users/me/calendarList/${id}?fields=id,accessRole,deleted,hidden`;
        let access = await call(metadata, { headers: authHeaders(current.access) });
        if (access.status === 401) {
          current = await refresh(client, credential);
          if (typeof current === 'string') return current;
          access = await call(metadata, { headers: authHeaders(current.access) });
        }
        if (!access.ok) {
          if (access.status === 401) return 'authentication';
          if (isMissing(access.status)) return 'missing';
          if (access.status === 403) {
            const problem = await record(access);
            const errors = (problem.error as { errors?: { reason?: string }[] } | undefined)?.errors;
            if (errors?.some(({ reason }) => reason === 'insufficientPermissions')) return 'authentication';
            if (errors?.some(({ reason }) => reason === 'forbidden')) return 'missing';
          }
          return 'retry';
        }
        const calendar = await record(access);
        if (calendar.id !== target.id || calendar.accessRole !== 'owner' || calendar.deleted || calendar.hidden) return 'missing';
        const body = googleEventPayload(key, target.sourceId, target.id, event);
        const events = `${calendarApi}/calendars/${id}/events`;
        const verify = async () => {
          const lookup = await call(`${events}/${body.id}?fields=id,status,extendedProperties(private)`, { headers: authHeaders(current.access) });
          if (!lookup.ok) return lookup.status === 401 ? 'authentication' as const : 'uncertain' as const;
          const value = await record(lookup);
          const marker = (value.extendedProperties as { private?: { jarvisPetRequest?: unknown } } | undefined)?.private?.jarvisPetRequest;
          return value.id === body.id && value.status !== 'cancelled' && marker === body.id ? 'saved' as const : 'uncertain' as const;
        };
        if (checkOnly) return await verify();
        attempted = true;
        const response = await call(`${events}?sendUpdates=none&fields=id`, {
          method: 'POST', headers: { ...authHeaders(current.access), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        if (response.ok) return (await record(response)).id === body.id ? 'saved' : 'uncertain';
        if (response.status === 409) return await verify();
        if (response.status === 401) return 'authentication';
        if (isMissing(response.status)) return 'missing';
        if ([400, 403, 429].includes(response.status)) return 'retry';
        return 'uncertain';
      } catch { return attempted || checkOnly ? 'uncertain' : 'retry'; }
    },
  };
}
