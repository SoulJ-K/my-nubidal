import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { FollowupService } from '../src/assistant/followup';
import { localInstant } from '../src/assistant/move-proposal';
import { PanelController } from '../src/assistant/panel-controller';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { openBundleLinks, removeBundleLink } from '../src/main/bundle-links';
import { readAppLink } from '../src/shared/app-link';
import { BUNDLE_LINK_LIMIT, readLinkBundle, type BundleLink } from '../src/shared/bundle-links';
import type { PageTarget } from '../src/shared/page-link';
import { FollowupRepository } from '../src/storage/followup-repository';
import { ScheduleRepository, scheduleDatabasePath } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';

const base = new Date(2026, 10, 21, 10).getTime();
const page = 'https://example.test/board';
const nextPage = 'http://notes.example.test/';
const appPath = '/Applications/Sample Editor.app';
const stored = JSON.stringify({ path: appPath, bundleId: 'test.jarvis.editor', signer: 'team:TEST123456',
  version: '00000000-0000-4000-8000-000000000001' });

function workspace(t: test.TestContext, now = () => base, openRepeatPage?: (url: string) => Promise<void>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-bundle-links-'));
  const age = { stage: 'baby' as 'egg' | 'baby', child: true };
  const start = () => {
    const timers = new TimerService(new TimerRepository(dir), { wall: now, monotonic: now }, () => {}, () => {});
    const followups = new FollowupService(new FollowupRepository(dir), now);
    const schedules = new ReminderService(new ScheduleRepository(dir), now, undefined, () => {}, { child: () => age.child, openRepeatPage });
    const tasks = new TaskService(dir, now, () => age.stage === 'baby', () => {}, () => age.child);
    const panel = new PanelController(timers, schedules, followups, () => age.stage, () => {}, async () => ({ ok: true, message: '' }), now);
    panel.useTasks(tasks);
    return { panel, tasks, schedules, close: () => { timers.dispose(); followups.dispose(); schedules.dispose(); tasks.dispose(); } };
  };
  let current = start();
  t.after(() => { current.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, age, get current() { return current; }, reopen: () => { current.close(); return current = start(); } };
}

function read(panel: PanelController, target: PageTarget) {
  const item = panel.readBundle(target);
  assert.ok(item);
  return item;
}

test('baby single links survive and the child can combine verified apps and websites without affecting the task', t => {
  const { age, current: { panel, tasks }, reopen } = workspace(t);
  const draft = tasks.ask('오늘은 자료 검토 추가해 줘');
  assert.ok(draft?.kind === 'confirm');
  const task = tasks.confirm(draft.token).created!;
  const target = { kind: 'task', id: task.id } as const;
  age.child = false;
  assert.equal(panel.state().canBundleLinks, undefined);
  assert.equal(panel.readBundle(target), null);
  assert.ok(panel.savePage(target, page).ok);
  assert.equal(panel.saveApp(target, stored, null).ok, false);
  age.stage = 'egg';
  age.child = true;
  assert.equal(panel.readBundle(target), null);
  age.stage = 'baby';
  assert.equal(panel.state().canBundleLinks, true);
  assert.equal(panel.readBundle({ kind: 'task', id: 'guide-fake' }), null);
  const original = read(panel, target);
  assert.deepEqual(original.details.links, [{ kind: 'web', label: page }]);
  assert.equal(tasks.record(task.id)?.pageUrl, page);
  assert.equal(panel.changeBundle(target, original.details.revision, { web: 'file:///tmp/sample' }).ok, false);
  assert.equal(panel.changeBundle(target, original.details.revision, { web: 'https://user@example.test/' }).ok, false);
  assert.ok(panel.changeBundle(target, original.details.revision, { app: stored }).ok);
  assert.equal(panel.changeBundle(target, original.details.revision, { remove: 0 }).ok, false);
  const mixed = read(panel, target);
  assert.deepEqual(mixed.details.links, [{ kind: 'web', label: page }, { kind: 'app', label: 'Sample Editor' }]);
  assert.equal(panel.changeBundle(target, mixed.details.revision, { web: ' HTTPS://EXAMPLE.TEST/board ' }).ok, false);
  assert.equal(panel.changeBundle(target, mixed.details.revision, { app: stored }).ok, false);
  assert.equal(panel.changeBundle(target, mixed.details.revision, { remove: 0.5 }).ok, false);
  assert.equal(panel.savePage(target, null).ok, false);
  assert.ok(tasks.addCheck(task.id, '자료 확인').ok);
  const move = tasks.prepare(task.id, 'move', '2026-11-22');
  assert.ok(move.kind === 'confirm' && tasks.confirm(move.token).ok);
  assert.ok(tasks.complete(task.id).ok);

  const restarted = reopen();
  assert.deepEqual(read(restarted.panel, target).details.links, mixed.details.links);
  assert.equal(restarted.tasks.record(task.id)?.status, 'done');
  assert.equal(restarted.tasks.record(task.id)?.checklist?.[0].text, '자료 확인');
  assert.equal(restarted.panel.todaySnapshot().today.done.find(row => row.key === `task:${task.id}`)?.bundleLinkCount, 2);
  for (let remaining = 2; remaining > 0; remaining--) {
    const current = read(restarted.panel, target);
    assert.equal(current.details.links.length, remaining);
    assert.ok(restarted.panel.changeBundle(target, current.details.revision, { remove: 0 }).ok);
  }
  assert.deepEqual(read(restarted.panel, target).links, []);
});

test('a live repeat opens only its current websites once, even without system notifications', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-repeat-pages-'));
  let now = base;
  const opened: string[] = [];
  const start = () => new ReminderService(new ScheduleRepository(dir), () => now, undefined, () => {}, {
    openRepeatPage: async url => { opened.push(url); },
  });
  let service = start();
  t.after(() => { service.dispose(); rmSync(dir, { recursive: true, force: true }); });
  const next = () => service.views().find(row => row.recurrence && row.status === 'pending')!;
  assert.ok(service.preview('once', '오늘 오후 5시 자료 확인 알람').ok && service.confirm('once').ok);
  assert.ok(service.pageItem({ kind: 'alarm', id: 'once' })?.save(nextPage));
  assert.ok(service.preview('daily', '매일 오후 5시 자료 확인 리마인더').ok && service.confirm('daily').ok);
  assert.ok(service.pageItem(next())?.save(page));
  service.dispose();
  service = start();
  now = next().dueAt;
  service.tick();
  service.tick();
  assert.deepEqual(opened, [page]);
  assert.ok(service.pageItem(next())?.saveBundle(JSON.stringify([
    { kind: 'web', url: nextPage }, { kind: 'app', stored }, { kind: 'web', url: page },
  ])));
  assert.ok(service.cancel(next().id).ok);
  now = next().dueAt + 60_000;
  service.tick();
  assert.deepEqual(opened, [page, nextPage, page]);
  now = next().dueAt + 60_001;
  service.tick();
  now = next().dueAt;
  service.dispose();
  service = start();
  service.tick();
  assert.ok(service.records().some(row => row.reason === 'recovered'));
  assert.ok(service.pageItem(next())?.saveBundle(null));
  now = next().dueAt;
  service.tick();
  assert.deepEqual(opened, [page, nextPage, page], 'late, recovered and unlinked rounds do not launch pages');
});

test('manual opening is per repeat, survives growth and restart, and never answers the card', async t => {
  let now = base;
  const opened: string[] = [];
  const work = workspace(t, () => now, async url => { opened.push(url); });
  work.age.child = false;
  const first = work.current;
  for (const id of ['a', 'b']) {
    assert.ok(first.schedules.preview(id, '매일 오후 5시 자료 확인 알람').ok && first.schedules.confirm(id).ok);
  }
  const pending = (id: string) => work.current.schedules.views().find(r => r.status === 'pending' && r.recurrence?.id === id)!;
  const a = pending('a');
  assert.ok(first.panel.savePage(a, page, false).ok);
  assert.ok(first.panel.savePage(pending('b'), nextPage).ok);
  work.age.child = true;
  const { panel, schedules } = work.reopen();
  const update = (change: Parameters<PanelController['changeBundle']>[2]) =>
    panel.changeBundle(a, read(panel, a).details.revision, change);
  assert.equal(read(panel, a).details.autoOpen, false);
  assert.ok(update({ app: stored }).ok);
  assert.ok(update({ web: nextPage }).ok);
  now = a.dueAt;
  schedules.tick();
  assert.deepEqual(opened, [nextPage], 'same title, independent rule');
  assert.ok(panel.acknowledge(a));
  const before = panel.state().card!;
  assert.equal(before.repeatPageCount, 2);
  const action = { type: 'reopen-pages', kind: a.kind, id: a.id, round: 0 } as const;
  assert.ok((await panel.action(action)).ok);
  assert.deepEqual(opened, [nextPage, page, nextPage]);
  assert.deepEqual(panel.state().card, before);
  const old = read(panel, a).details.revision;
  assert.ok(update({ autoOpen: true }).ok);
  assert.equal(panel.changeBundle(a, old, { autoOpen: false }).ok, false);
  assert.equal(read(panel, pending('a')).details.autoOpen, true);
  assert.ok((await panel.action({ ...action, type: 'done' })).ok);
  assert.equal((await panel.action(action)).ok, false);
  assert.ok(schedules.stopRecurrence('b').ok);
  now = pending('a').dueAt;
  schedules.tick();
  assert.deepEqual(opened, [nextPage, page, nextPage, page, nextPage]);
});

test('old schedule schema, repeated scope, one-time move and rollback retain the correct bundle', t => {
  const work = workspace(t);
  const oldDb = new DatabaseSync(scheduleDatabasePath(work.dir));
  oldDb.exec('DROP TABLE schedule_link_bundles; DROP TABLE manual_repeat_pages');
  oldDb.close();
  const { panel, schedules } = work.reopen();
  assert.ok(schedules.preview('one', '오늘 오후 1시 자료 확인 알람').ok && schedules.confirm('one').ok);
  const target = { kind: 'alarm', id: 'one' } as const;
  assert.ok(panel.saveApp(target, stored, null).ok);
  assert.ok(panel.changeBundle(target, read(panel, target).details.revision, { web: page }).ok);
  assert.equal(panel.state().items.find(row => row.id === target.id)?.bundleLinkCount, 2);
  const fault = new DatabaseSync(scheduleDatabasePath(work.dir));
  fault.exec("CREATE TRIGGER refuse_move BEFORE UPDATE ON schedule_link_bundles BEGIN SELECT RAISE(ABORT, 'TEST_LINK_MOVE'); END");
  const moved = localInstant(base + 4 * 3600000);
  assert.throws(() => schedules.move('one', 'new', moved), /TEST_LINK_MOVE/);
  assert.equal(read(panel, target).links.length, 2);
  fault.exec('DROP TRIGGER refuse_move');
  fault.close();
  assert.ok(schedules.move('one', 'new', moved).ok);
  assert.equal(panel.readBundle(target), null);
  assert.equal(read(panel, { ...target, id: 'new' }).links.length, 2);

  assert.ok(schedules.preview('repeat', '매일 오후 5시 자료 확인 리마인더').ok && schedules.confirm('repeat').ok);
  const first = schedules.views().find(row => row.recurrence)!;
  const repeat = { kind: 'reminder', id: first.id } as const;
  assert.equal(read(panel, repeat).details.repeated, true);
  assert.ok(panel.changeBundle(repeat, read(panel, repeat).details.revision, { web: nextPage }).ok);
  assert.ok(panel.changeBundle(repeat, read(panel, repeat).details.revision, { app: stored }).ok);
  assert.ok(schedules.cancel(first.id).ok);
  const next = schedules.views().find(row => row.recurrence)!;
  assert.notEqual(next.id, first.id);
  assert.equal(panel.readBundle(repeat), null);
  const restarted = work.reopen();
  assert.deepEqual(read(restarted.panel, { ...repeat, id: next.id }).links, [{ kind: 'web', url: nextPage }, { kind: 'app', stored }]);
});

test('bundle size is enforced and unchanged list refreshes add no row query or app inspection', t => {
  const { current: { panel, schedules } } = workspace(t);
  assert.ok(schedules.preview('one', '오늘 오후 1시 자료 확인 알람').ok && schedules.confirm('one').ok);
  const target = { kind: 'alarm', id: 'one' } as const;
  for (let i = 0; i < BUNDLE_LINK_LIMIT; i++) {
    assert.ok(panel.changeBundle(target, read(panel, target).details.revision, { web: `https://example.test/${i}` }).ok);
  }
  assert.equal(panel.changeBundle(target, read(panel, target).details.revision, { app: stored }).ok, false);
  assert.throws(() => readLinkBundle('[{"kind":"web","url":"file:///tmp/sample"}]'), /LINK_BUNDLE_INVALID/);
  panel.state();
  const prepare = DatabaseSync.prototype.prepare;
  let reads = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function(this: DatabaseSync, sql: string) {
    if (sql.startsWith('SELECT s.*') || sql.startsWith('SELECT document FROM schedule_link_bundles')) reads++;
    return prepare.call(this, sql);
  });
  for (let i = 0; i < 120; i++) assert.equal(panel.state().items[0].bundleLinkCount, BUNDLE_LINK_LIMIT);
  assert.equal(reads, 0);
});

test('opening a mixed list validates apps, continues after failures and stops if the session or list changes', async () => {
  const link: BundleLink = { kind: 'app', stored };
  const secondPath = '/Applications/Sample Reader.app';
  const reader: BundleLink = { kind: 'app', stored: stored.replace(appPath, secondPath).replace('.editor', '.reader') };
  const links: BundleLink[] = [{ kind: 'web', url: page }, link, { kind: 'web', url: nextPage }, reader];
  const observed: string[] = [];
  const app = readAppLink(stored)!.identity!;
  let active = true;
  const actions = {
    resolveApp: async (value: string) => ({
      ...app, path: value, bundleId: value === secondPath ? 'test.jarvis.reader' : app.bundleId, stillAtPath: () => true,
    }),
    openApp: async (value: string) => { observed.push(value); return ''; },
    openWeb: async (value: string) => { observed.push(value); },
  };
  assert.equal((await openBundleLinks(links, () => true, actions)).ok, true);
  assert.deepEqual(observed.splice(0), [page, appPath, nextPage, secondPath]);
  const partial = await openBundleLinks(links, () => true, { ...actions,
    resolveApp: async () => ({ ...app, bundleId: 'test.jarvis.other', stillAtPath: () => true }),
    openWeb: async value => { if (value === page) throw new Error('simulated failure'); observed.push(value); } });
  assert.equal(partial.ok, false);
  assert.match(partial.message, /4개 중 1개/);
  assert.match(partial.message, /Sample Editor/);
  assert.deepEqual(observed.splice(0), [nextPage]);
  const legacy: BundleLink = { kind: 'app', stored: appPath };
  assert.match((await openBundleLinks([legacy], () => true, actions)).message, /다시 선택/);
  const stale = await openBundleLinks(links, () => active, { ...actions, resolveApp: async () => {
    active = false;
    return { ...app, stillAtPath: () => true };
  } });
  assert.equal(stale.ok, false);
  assert.match(stale.message, /중단/);
  assert.deepEqual(observed, [page]);
});

test('an app can be selected again or replaced at the limit without changing other entries', t => {
  const { current: { panel, schedules } } = workspace(t);
  assert.ok(schedules.preview('one', '오늘 오후 1시 자료 확인 알람').ok && schedules.confirm('one').ok);
  const target = { kind: 'alarm', id: 'one' } as const;
  const change = (input: Parameters<PanelController['changeBundle']>[2]) =>
    panel.changeBundle(target, read(panel, target).details.revision, input);
  const second = stored.replace(appPath, '/Applications/Test Reader.app');
  const third = stored.replace(appPath, '/Applications/Test Writer.app');
  assert.ok(change({ app: stored }).ok);
  assert.ok(change({ app: second }).ok);
  for (let i = 2; i < BUNDLE_LINK_LIMIT; i++) assert.ok(change({ web: `https://example.test/${i}` }).ok);
  const original = read(panel, target);
  assert.equal(change({ app: third }).ok, false);
  assert.equal(change({ app: third, replace: 2 }).ok, false);
  assert.equal(change({ app: second, replace: 0 }).ok, false);
  assert.ok(change({ app: stored, replace: 0 }).ok);
  const reselected = read(panel, target);
  assert.notEqual(reselected.details.revision, original.details.revision);
  assert.deepEqual(reselected.links, original.links);
  assert.ok(change({ app: third, replace: 0 }).ok);
  const replaced = read(panel, target);
  assert.deepEqual(replaced.links, [{ kind: 'app', stored: third }, ...original.links.slice(1)]);
  assert.equal(panel.changeBundle(target, original.details.revision, { app: second, replace: 0 }).ok, false);
});

test('repeat app removal requires fresh confirmation, including after an edit is reversed', async t => {
  const { current: { panel, schedules } } = workspace(t);
  assert.ok(schedules.preview('repeat', '매일 오후 5시 자료 확인 리마인더').ok && schedules.confirm('repeat').ok);
  const row = schedules.views()[0];
  const target = { kind: row.kind, id: row.id };
  assert.ok(panel.changeBundle(target, read(panel, target).details.revision, { app: stored }).ok);
  const attempt = (confirm: (label: string) => Promise<boolean>, visible = () => true) => {
    const current = read(panel, target);
    const { revision } = current.details;
    return removeBundleLink(current, 0, confirm, () => visible() && panel.readBundle(target)?.details.revision === revision,
      index => panel.changeBundle(target, revision, { remove: index }));
  };
  const cancelled = await attempt(async label => { assert.equal(label, 'Sample Editor'); return false; });
  assert.ok(!cancelled.ok && cancelled.cancelled);
  let visible = true;
  const closed = await attempt(async () => { visible = false; return true; }, () => visible);
  assert.equal(closed.ok, false);
  const reversed = await attempt(async () => {
    assert.ok(panel.changeBundle(target, read(panel, target).details.revision, { web: page }).ok);
    assert.ok(panel.changeBundle(target, read(panel, target).details.revision, { remove: 1 }).ok);
    return true;
  });
  assert.equal(reversed.ok, false);
  const changedScope = await attempt(async () => {
    const preview = schedules.previewRepeatTime({ ...target, dueAt: row.dueAt, clock: '18:00', scope: 'series' });
    assert.ok(preview.ok && schedules.changeRepeatTime(preview.plan).ok);
    return true;
  });
  assert.equal(changedScope.ok, false);
  assert.deepEqual(read(panel, target).links, [{ kind: 'app', stored }]);
  assert.ok((await attempt(async () => true)).ok);
  assert.deepEqual(read(panel, target).links, []);
});
