import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { MemoService } from '../src/assistant/memos';
import { ReminderService } from '../src/assistant/reminders';
import { ChildOnboarding } from '../src/main/child-onboarding';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';

function fixture(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-child-guide-test-'));
  const store = new OnboardingRepository(directory);
  const now = () => new Date(2026, 10, 20, 8).getTime();
  const schedules = new ReminderService(new ScheduleRepository(directory), now, undefined, () => {}, { child: () => true });
  const memos = new MemoService(directory, now, () => true);
  loadOrCreateEgg(directory);
  t.after(() => { memos.dispose(); schedules.dispose(); rmSync(directory, { recursive: true, force: true }); });
  let reads = 0, failures = 0;
  const newGuide = () => new ChildOnboarding(store,
    id => { reads++; return schedules.oneTimeRecord(id); }, {
      text: id => { reads++; return memos.text(id); },
      remove: id => memos.remove(id),
    }, () => true, () => {}, () => { failures++; });
  return { store, schedules, memos, newGuide, reads: () => reads, failures: () => failures };
}

test('recovers durable schedule and memo writes by their reserved identifiers', t => {
  const f = fixture(t);
  const guide = f.newGuide();
  guide.open();
  guide.act('start');
  const scheduleId = guide.act('arm')?.armedId;
  assert.ok(scheduleId);
  const proposal = f.schedules.preview(scheduleId, '내일 지도 반납 알려 주세요');
  assert.ok(proposal.ok && proposal.filledTime);
  assert.ok(guide.validateTime(proposal, false));
  assert.ok(f.schedules.confirm(scheduleId).ok);
  const save = f.store.save;
  f.store.save = () => { throw Error('SYNTHETIC_PROGRESS_FAILURE'); };
  guide.saved(scheduleId);
  assert.equal(f.failures(), 1);
  assert.equal(guide.view()?.step, 'child-time');
  f.store.save = save;
  const resumed = f.newGuide();
  resumed.open();
  assert.equal(resumed.view()?.step, 'child-list');
  assert.equal(resumed.view()?.scheduleAt, f.schedules.oneTimeRecord(scheduleId)?.dueAt);
  assert.equal(f.schedules.records().length, 1);
  resumed.act('listed', scheduleId);
  const memoId = resumed.act('arm')?.armedId;
  assert.ok(memoId);
  const draft = f.memos.ask('표지 색깔은 초록 메모해 둬', { kind: 'save', id: memoId });
  assert.ok(draft?.kind === 'confirm');
  assert.ok(f.memos.confirm(draft.token).ok);
  f.store.save = () => { throw Error('SYNTHETIC_PROGRESS_FAILURE'); };
  resumed.saved(memoId);
  assert.equal(f.failures(), 2);
  assert.equal(resumed.view()?.step, 'memo-save');
  f.store.save = save;
  const reread = f.newGuide();
  reread.open();
  assert.equal(reread.view()?.step, 'memo-find');
  assert.equal(reread.act('listed', memoId)?.step, 'memo-find', 'same id alone does not advance search');
  reread.memoResults([{ id: 'unrelated' }]);
  assert.equal(reread.act('listed', memoId)?.step, 'memo-find');
  const search = f.memos.ask('표지 색깔 뭐였더라?', { kind: 'find', id: memoId });
  assert.ok(search?.kind === 'items');
  reread.memoResults(search.items);
  assert.equal(reread.act('listed', memoId)?.step, 'memo-choice');
  reread.act('delete-memo');
  f.store.save = () => { throw Error('SYNTHETIC_PROGRESS_FAILURE'); };
  reread.act('clean');
  assert.equal(f.memos.text(memoId), undefined);
  assert.equal(reread.view()?.step, 'memo-delete');
  f.store.save = save;
  const afterDeletion = f.newGuide();
  afterDeletion.open();
  assert.equal(afterDeletion.view()?.step, 'finished');
  assert.equal(afterDeletion.view()?.memoOutcome, 'removed');
  assert.equal(f.store.read('egg'), null);
  assert.equal(f.store.read('baby'), null);
});

test('ordinary reads and unrelated events do not read practice storage; explanations persist independently', t => {
  const f = fixture(t);
  const guide = f.newGuide();
  assert.equal(guide.showExplanation('morning'), true);
  assert.equal(guide.showExplanation('morning'), false);
  assert.equal(f.store.read('child')?.step, 'offer');
  guide.open();
  guide.act('start');
  const id = guide.act('arm')?.armedId;
  const reads = f.reads();
  for (let check = 0; check < 120; check++) {
    assert.ok(id && guide.accepts('child-time', id));
    assert.equal(guide.view()?.step, 'child-time');
    assert.equal(guide.menuLabel, '어린이 안내 이어하기…');
    guide.saved('unrelated');
    guide.memoResults([{ id: 'unrelated' }]);
    assert.equal(guide.needsExplanation('morning'), false);
  }
  assert.equal(f.reads(), reads);
  guide.act('skip');
  assert.equal(guide.showExplanation('move'), true);
  const restarted = f.newGuide();
  restarted.open();
  assert.equal(restarted.view()?.step, 'skipped');
  assert.equal(restarted.showExplanation('move'), false);
  assert.equal(restarted.act('start')?.step, 'child-time');
  assert.equal(restarted.needsExplanation('morning'), false);
  assert.equal(restarted.needsExplanation('move'), false);
});

test('AI help defaults on for an existing child and remembers the switch and one-time notice', t => {
  const { store, newGuide } = fixture(t);
  store.save('child', { step: 'finished', scheduleId: null, scheduleAt: null, memoId: null,
    morningExplained: true, moveExplained: true });
  const guide = newGuide();
  assert.equal(guide.aiHelp, true);
  assert.equal(guide.needsAIExplanation, true);
  assert.equal(guide.setAIHelp(false), true);
  const restored = newGuide();
  assert.equal(restored.aiHelp, false);
  assert.equal(restored.showAIExplanation(), false);
  assert.equal(restored.setAIHelp(true), true);
  assert.equal(restored.showAIExplanation(), true);
  const resumed = newGuide();
  assert.equal(resumed.needsAIExplanation, false);
  resumed.open();
  resumed.act('start');
  assert.equal(newGuide().needsAIExplanation, false);
});
