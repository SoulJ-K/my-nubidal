import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { TaskService } from '../src/assistant/tasks';
import { BabyOnboarding } from '../src/main/baby-onboarding';
import { OnboardingRepository } from '../src/storage/onboarding-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';

function fixture(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-baby-guide-test-'));
  const store = new OnboardingRepository(directory);
  const tasks = new TaskService(directory, () => new Date(2026, 10, 20, 10).getTime());
  t.after(() => { tasks.dispose(); rmSync(directory, { recursive: true, force: true }); });
  loadOrCreateEgg(directory);
  let reads = 0;
  let failures = 0;
  const newGuide = () => new BabyOnboarding(store, {
    record: id => { reads++; return tasks.record(id); },
    prepare: (id, action) => tasks.prepare(id, action),
    confirm: token => tasks.confirm(token),
  }, () => true, () => {}, () => { failures++; });
  const insert = (text: string, id?: string) => {
    const draft = tasks.ask(text, id);
    assert.ok(draft?.kind === 'confirm' && tasks.confirm(draft.token).ok);
  };
  return { tasks, store, newGuide, insert, reads: () => reads, failures: () => failures };
}

test('recovers an already written practice task after closing and a failed progress write', t => {
  const f = fixture(t);
  const guide = f.newGuide();
  guide.offer();
  guide.act('start');
  const id = guide.act('arm')?.armedId;
  assert.ok(id);
  f.insert('오늘은 지도책을 읽어야 합니다.', id);
  const save = f.store.save;
  f.store.save = () => { throw new Error('SYNTHETIC_PROGRESS_FAILURE'); };
  guide.taskChanged(id);
  assert.equal(f.failures(), 1);
  assert.equal(guide.view()?.step, 'task');
  f.store.save = save;
  guide.hide();
  const restarted = f.newGuide();
  restarted.open();
  assert.equal(restarted.view()?.step, 'task-list');
  assert.equal(restarted.view()?.targetId, id);
  assert.equal(f.tasks.records().length, 1);
  assert.equal(f.store.read('egg'), null);
});

test('idle reads and unrelated task events avoid task storage, and skip can leave the target pending', t => {
  const f = fixture(t);
  const guide = f.newGuide();
  guide.open();
  guide.act('start');
  const id = guide.act('arm')?.armedId;
  assert.ok(id);
  f.insert('오늘 연필 깎기 추가해 줘', id);
  guide.taskChanged(id);
  const reads = f.reads();
  for (let i = 0; i < 120; i++) {
    assert.equal(guide.view()?.step, 'task-list');
    assert.equal(guide.menuLabel, '아기 안내 이어하기…');
    guide.taskChanged('unrelated');
  }
  assert.equal(f.reads(), reads);
  guide.act('skip');
  assert.equal(guide.view()?.canClean, true);
  assert.equal(guide.act('keep')?.step, 'skipped');
  assert.equal(f.tasks.record(id)?.status, 'pending');
});
