import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { localInstant } from '../src/assistant/move-proposal';
import { normalizePageUrl } from '../src/shared/page-link';
import { ScheduleRepository, scheduleDatabasePath } from '../src/storage/schedule-repository';
import { TaskRepository } from '../src/storage/task-repository';

const page = 'https://example.test/check?a=1#notes';
const updatedPage = 'http://example.test:8080/updated';
const base = new Date(2026, 10, 18, 10).getTime();
function workspace(t: test.TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-page-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('only explicit HTTP and HTTPS addresses can be saved or handed to the browser', () => {
  assert.equal(normalizePageUrl(' HTTPS://EXAMPLE.TEST/check?a=1#notes '), page);
  assert.equal(normalizePageUrl(updatedPage), updatedPage);
  assert.equal(normalizePageUrl('https://example.test/문서'), 'https://example.test/%EB%AC%B8%EC%84%9C');
  for (const invalid of [
    '', null, 123, 'example.test', '//example.test', 'https:example.test', 'https:///example.test',
    'file:///tmp/page.html', 'ftp://example.test', 'javascript:alert(0)', 'data:text/html,test',
    'x-apple.systempreferences:privacy', 'http://u:p@example.test', 'http://@example.test',
    'https://example.test:99999', 'https://example.test/has a space', 'https://ex\nample.test',
    'https://example.test\\example', 'https://example.test/' + 'a'.repeat(2048),
  ]) assert.equal(normalizePageUrl(invalid), null, String(invalid).slice(0, 60));
});

test('a pre-link schedule database opens and keeps links across restart, both move paths and repeat skips', t => {
  const directory = workspace(t);
  let now = base;
  const start = () => new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {});
  new ScheduleRepository(directory).close();
  const old = new DatabaseSync(scheduleDatabasePath(directory));
  const original = localInstant(base + 3600000);
  old.exec('DROP TABLE schedule_pages');
  old.prepare(`INSERT INTO schedules VALUES ('once', 'alarm', '확인', ?, ?, ?, ?, ?, 'pending', NULL, 'not-requested', 0, NULL)`)
    .run(original.dueAt, original.localDateTime, Intl.DateTimeFormat().resolvedOptions().timeZone, original.utcOffsetMinutes, now);
  old.close();

  let service = start();
  t.after(() => service.dispose());
  const alarm = (id: string) => ({ kind: 'alarm' as const, id });
  const reminder = (id: string) => ({ kind: 'reminder' as const, id });
  assert.equal(service.pageItem(alarm('once'))?.url, null);
  assert.equal(service.pageItem(reminder('once')), null);
  assert.equal(service.pageItem(alarm('missing')), null);
  assert.ok(service.pageItem(alarm('once'))?.save(page));

  const fault = new DatabaseSync(scheduleDatabasePath(directory));
  fault.exec("CREATE TRIGGER refuse_page_move BEFORE UPDATE ON schedule_pages BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_WRITE_FAILED'); END");
  assert.throws(() => service.move('once', 'moved', localInstant(base + 7200000)), /SYNTHETIC_WRITE_FAILED/);
  assert.equal(service.records().find(row => row.id === 'once')?.status, 'pending');
  assert.equal(service.pageItem(alarm('once'))?.url, page);
  assert.equal(service.pageItem(alarm('moved')), null);
  fault.exec('DROP TRIGGER refuse_page_move');
  fault.close();

  assert.ok(service.move('once', 'moved', localInstant(base + 7200000)).ok);
  assert.equal(service.pageItem(alarm('once')), null);
  assert.equal(service.pageItem(alarm('moved'))?.url, page);
  now = base + 7200000;
  service.tick();
  service.acknowledge('moved');
  assert.ok(service.moveAfterRinging('moved', 'after-ring', localInstant(base + 10800000)).ok);
  assert.equal(service.pageItem(alarm('after-ring'))?.url, page);

  assert.ok(service.preview('repeat', '매일 오후 5시 일정 확인 리마인더').ok);
  assert.ok(service.confirm('repeat').ok);
  const first = service.records().find(row => row.recurrence)!;
  assert.equal(service.pageItem(reminder(first.id))?.repeated, true);
  assert.ok(service.pageItem(reminder(first.id))?.save(updatedPage));
  assert.ok(service.cancel(first.id).ok);
  const next = service.views().find(row => row.recurrence)!;
  assert.notEqual(next.id, first.id);

  service.dispose();
  service = start();
  assert.equal(service.pageItem(alarm('after-ring'))?.url, page);
  assert.equal(service.pageItem(reminder(next.id))?.url, updatedPage);
  assert.equal(service.pageItem(reminder(first.id)), null);
  assert.ok(service.pageItem(reminder(next.id))?.save(null));
  assert.equal(service.records().find(row => row.id === next.id)?.hasPage, undefined);
  assert.ok(service.stopRecurrence(next.recurrence!.id).ok);
  assert.equal(service.pageItem(reminder(next.id)), null);
});

test('date-only task links follow moves and completions, remain independent and survive reopen', t => {
  const directory = workspace(t);
  let tasks = new TaskService(directory, () => base);
  t.after(() => tasks.dispose());
  for (let i = 0; i < 2; i++) {
    const draft = tasks.ask('오늘 시험 자료 확인 추가해 줘');
    assert.ok(draft?.kind === 'confirm' && tasks.confirm(draft.token).ok);
  }
  const [first, second] = tasks.records();
  assert.equal(tasks.pageItem(first.id)?.url, null);
  assert.ok(tasks.pageItem(first.id)?.save(page));
  assert.equal(tasks.pageItem(second.id)?.url, null);
  const move = tasks.prepare(first.id, 'move', '2026-11-19');
  assert.ok(move.kind === 'confirm' && tasks.confirm(move.token).ok);
  assert.ok(tasks.complete(first.id).ok);
  assert.ok(tasks.pageItem(second.id)?.save(updatedPage));
  const cancel = tasks.prepare(second.id, 'cancel');
  assert.ok(cancel.kind === 'confirm' && tasks.confirm(cancel.token).ok);
  tasks.dispose();
  tasks = new TaskService(directory, () => base);
  assert.equal(tasks.records().find(row => row.id === first.id)?.date, '2026-11-19');
  assert.equal(tasks.pageItem(first.id)?.url, page);
  assert.equal(tasks.pageItem(second.id), null);
  assert.ok(tasks.pageItem(first.id)?.save(null));
  assert.equal(tasks.pageItem(first.id)?.url, null);
  assert.equal(tasks.records().find(row => row.id === first.id)?.status, 'done');
});

test('120 unchanged reads reuse the linked schedule and task rows without new list queries', t => {
  const directory = workspace(t);
  const schedules = new ReminderService(new ScheduleRepository(directory), () => base, undefined, () => {});
  const tasks = new TaskService(directory, () => base);
  t.after(() => { schedules.dispose(); tasks.dispose(); });
  assert.ok(schedules.preview('item', '오늘 오후 1시 확인 알람').ok);
  assert.ok(schedules.confirm('item').ok);
  assert.ok(schedules.pageItem({ id: 'item', kind: 'alarm' })?.save(page));
  const draft = tasks.ask('오늘 확인 추가해 줘');
  assert.ok(draft?.kind === 'confirm' && tasks.confirm(draft.token).ok);
  assert.ok(tasks.pageItem(tasks.records()[0].id)?.save(page));
  schedules.views(); tasks.records();

  const prepare = DatabaseSync.prototype.prepare;
  let scheduleReads = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
    if (sql.startsWith('SELECT s.*')) scheduleReads++;
    return prepare.call(this, sql);
  });
  const taskReads = t.mock.method(TaskRepository.prototype, 'all');
  for (let i = 0; i < 120; i++) {
    assert.ok(schedules.views()[0].hasPage);
    assert.equal(tasks.records()[0].pageUrl, page);
  }
  assert.equal(scheduleReads, 0);
  assert.equal(taskReads.mock.callCount(), 0);
});
