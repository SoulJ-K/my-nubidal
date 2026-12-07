import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { localInstant } from '../src/assistant/move-proposal';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { resolveInstalledApp } from '../src/main/installed-app';
import { appLinkName, readAppLink, sameInstalledApp } from '../src/shared/app-link';
import { ScheduleRepository, scheduleDatabasePath } from '../src/storage/schedule-repository';

const first = '/Applications/시험 앱.app';
const second = '/Applications/다른 앱.app';
const encoded = (path: string, suffix = '0') => JSON.stringify({
  path, bundleId: 'test.jarvis.example', signer: 'team:TEST123456', version: '00000000-0000-4000-8000-00000000000' + suffix,
});
const page = 'https://example.test/test';
const base = new Date(2026, 10, 18, 10).getTime();

function workspace(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-app-link-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('only an absolute Mac app bundle path supplies a list label', () => {
  assert.equal(appLinkName(first), '시험 앱');
  for (const input of [null, 5, 'X.app', 'file:///tmp/X.app', '/X.app/', '/X.app/tool',
    '/tmp/../X.app', '/tmp//X.app', '/tmp/.app', '/tmp/X\n.app', '/tmp/X.txt'])
    assert.equal(appLinkName(input), undefined);
});


test('legacy links need reselection while a verified publisher identity survives a normal update', () => {
  assert.deepEqual(readAppLink(first), { path: first, identity: null });
  const identity = readAppLink(encoded(first))?.identity;
  assert.ok(identity);
  assert.ok(sameInstalledApp(identity, { ...identity }));
  assert.equal(sameInstalledApp(identity, { ...identity, bundleId: 'test.jarvis.other' }), false);
  assert.equal(sameInstalledApp(identity, { ...identity, signer: 'team:OTHER12345' }), false);
  assert.equal(sameInstalledApp(identity, { ...identity, path: second }), false);
});

test('only real app bundles with an executable inside resolve, with no app launch', { skip: process.platform !== 'darwin' }, async t => {
  const directory = workspace(t);
  const bundle = path.join(directory, '시험 앱.app');
  const binary = path.join(bundle, 'Contents/MacOS/demo');
  const plist = path.join(bundle, 'Contents/Info.plist');
  mkdirSync(path.dirname(binary), { recursive: true });
  assert.equal(await resolveInstalledApp(bundle), null);
  const metadata = (type: string, exe: string) => writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict><key>CFBundlePackageType</key><string>${type}</string>
    <key>CFBundleExecutable</key><string>${exe}</string>
    <key>CFBundleIdentifier</key><string>test.jarvis.example</string></dict></plist>`);
  metadata('BNDL', 'demo');
  writeFileSync(binary, 'synthetic executable fixture', { mode: 0o700 });
  assert.equal(await resolveInstalledApp(bundle), null);
  metadata('APPL', '../demo');
  assert.equal(await resolveInstalledApp(bundle), null);
  metadata('APPL', 'demo');
  const original = await resolveInstalledApp(bundle);
  assert.equal(original?.path, realpathSync(bundle));
  assert.equal(original.bundleId, 'test.jarvis.example');
  assert.match(original.signer, /^sha256:/);
  assert.ok(original.stillAtPath());
  const resource = path.join(bundle, 'Contents/resource');
  writeFileSync(resource, 'changed content');
  const changed = await resolveInstalledApp(bundle);
  assert.ok(changed && !sameInstalledApp(original, changed));
  rmSync(resource);
  const same = await resolveInstalledApp(bundle);
  assert.ok(same && sameInstalledApp(original, same));
  chmodSync(binary, 0o600);
  assert.equal(await resolveInstalledApp(bundle), null);
  const external = path.join(directory, 'outside');
  writeFileSync(external, 'synthetic executable fixture', { mode: 0o700 });
  rmSync(binary);
  symlinkSync(external, binary);
  assert.equal(await resolveInstalledApp(bundle), null);
  assert.equal(await resolveInstalledApp(path.join(directory, 'missing.app')), null);
});

test('schedule links stay exclusive and follow both moves and repeat skips, including after reopen', t => {
  const directory = workspace(t);
  let now = base;
  const start = () => new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {});
  new ScheduleRepository(directory).close();
  const old = new DatabaseSync(scheduleDatabasePath(directory));
  old.exec('DROP TABLE schedule_apps');
  old.close();

  let service = start();
  t.after(() => service.dispose());
  const alarm = (id: string) => ({ kind: 'alarm' as const, id });
  const reminder = (id: string) => ({ kind: 'reminder' as const, id });
  assert.ok(service.preview('once', '오늘 오후 1시 확인 알람').ok);
  assert.ok(service.confirm('once').ok);
  assert.ok(service.pageItem(alarm('once'))?.save(page));
  assert.equal(service.pageItem(alarm('once'))?.saveApp(first), false);
  assert.equal(service.pageItem(alarm('once'))?.url, page);
  assert.ok(service.pageItem(alarm('once'))?.save(null));
  assert.ok(service.pageItem(alarm('once'))?.saveApp(first));
  assert.equal(service.pageItem(alarm('once'))?.save(page), false);
  assert.equal(service.records()[0].appName, '시험 앱');
  assert.equal(service.pageItem(reminder('once')), null);

  const fault = new DatabaseSync(scheduleDatabasePath(directory));
  fault.exec("CREATE TRIGGER refuse_app_move BEFORE UPDATE ON schedule_apps BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_APP_MOVE'); END");
  const movedAt = base + 4 * 3600000;
  assert.throws(() => service.move('once', 'moved', localInstant(movedAt)), /SYNTHETIC_APP_MOVE/);
  assert.equal(service.pageItem(alarm('once'))?.appLink, first);
  assert.equal(service.pageItem(alarm('moved')), null);
  fault.exec('DROP TRIGGER refuse_app_move');
  fault.close();
  assert.ok(service.move('once', 'moved', localInstant(movedAt)).ok);
  now = movedAt;
  service.tick();
  assert.ok(service.moveAfterRinging('moved', 'after-ring', localInstant(now + 3600000)).ok);
  assert.equal(service.pageItem(alarm('once')), null);
  assert.equal(service.pageItem(alarm('moved'))?.appLink, null);

  assert.ok(service.preview('series', '매일 오후 5시 업무 확인 리마인더').ok);
  assert.ok(service.confirm('series').ok);
  const original = service.views().find(row => row.recurrence)!;
  assert.ok(service.pageItem(reminder(original.id))?.saveApp(encoded(first)));
  const skipped = service.pageItem(reminder(original.id))!;
  assert.ok(service.cancel(original.id).ok);
  assert.equal(skipped.saveApp(null), false);
  const next = service.views().find(row => row.recurrence)!;
  service.dispose();
  service = start();
  assert.equal(service.pageItem(alarm('after-ring'))?.appLink, first);
  assert.equal(service.pageItem(reminder(original.id)), null);
  assert.equal(service.pageItem(reminder(next.id))?.appLink, encoded(first));
  const stale = service.pageItem(reminder(next.id))!;
  assert.ok(service.pageItem(reminder(next.id))?.saveApp(encoded(second)));
  assert.equal(stale.saveApp(null), false);
  assert.equal(service.pageItem(reminder(next.id))?.appLink, encoded(second));
  const sameChoice = service.pageItem(reminder(next.id))!;
  assert.ok(service.pageItem(reminder(next.id))?.saveApp(encoded(second, '1')));
  assert.equal(sameChoice.saveApp(null), false);
  assert.ok(service.pageItem(reminder(next.id))?.saveApp(null));
  assert.equal(service.pageItem(reminder(next.id))?.appLink, null);
  assert.equal(service.views().find(row => row.id === next.id)?.appName, undefined);
});

test('task app link survives moving, completing and reopening; a stale update preserves the current link', t => {
  const directory = workspace(t);
  let tasks = new TaskService(directory, () => base);
  t.after(() => tasks.dispose());
  const draft = tasks.ask('오늘 시험 자료 확인 추가해 줘');
  assert.ok(draft?.kind === 'confirm' && tasks.confirm(draft.token).ok);
  const [{ id }] = tasks.records();
  const stale = tasks.pageItem(id);
  assert.ok(tasks.pageItem(id)?.saveApp(first));
  assert.equal(stale?.save(page), false);
  assert.equal(tasks.pageItem(id)?.save(page), false);
  assert.ok(tasks.pageItem(id)?.saveApp(encoded(second)));
  const move = tasks.prepare(id, 'move', '2026-11-19');
  assert.ok(move.kind === 'confirm' && tasks.confirm(move.token).ok);
  assert.ok(tasks.complete(id).ok);
  tasks.dispose();
  tasks = new TaskService(directory, () => base);
  assert.equal(tasks.record(id)?.status, 'done');
  assert.equal(tasks.pageItem(id)?.appLink, encoded(second));
  assert.ok(tasks.pageItem(id)?.saveApp(null));
  assert.ok(tasks.pageItem(id)?.save(page));
  assert.equal(tasks.pageItem(id)?.url, page);
  assert.equal(tasks.pageItem(id)?.saveApp(first), false);
  assert.equal(tasks.pageItem('missing'), null);
  const pending = tasks.ask('오늘 파일 확인 추가해 줘');
  assert.ok(pending?.kind === 'confirm' && tasks.confirm(pending.token).ok);
  const pendingId = tasks.records().find(row => row.status === 'pending')!.id;
  assert.ok(tasks.pageItem(pendingId)?.saveApp(first));
  const cancel = tasks.prepare(pendingId, 'cancel');
  assert.ok(cancel.kind === 'confirm' && tasks.confirm(cancel.token).ok);
  assert.equal(tasks.pageItem(pendingId), null);
});
