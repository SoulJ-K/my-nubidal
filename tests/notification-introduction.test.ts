import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { NotificationIntroduction } from '../src/main/notification-introduction';
import type { NotificationPermission } from '../src/shared/notification-guidance';

function fixture(t: TestContext) {
  const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-notification-intro-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return () => new NotificationIntroduction(directory);
}
const suitable = () => true;

test('already-allowed notification permission is never suggested and is remembered on restart', async t => {
  const create = fixture(t);
  assert.equal(await create().claim(suitable, async () => 'allowed'), false);
  assert.equal(await create().claim(suitable, async () => { assert.fail('already settled'); }), false);
});

test('an explicitly denied permission stays in settings across restarts', async t => {
  const create = fixture(t);
  const intro = create();
  assert.equal(await intro.claim(suitable, async () => 'denied'), false);
  assert.equal(await intro.claim(suitable, async () => { assert.fail('already shown'); }), false);
  assert.equal(await create().claim(suitable, async () => { assert.fail('persisted across restart'); }), false);
});

test('waiting for permission does not consume a notice if the input is hidden first', async t => {
  const create = fixture(t);
  const intro = create();
  let active = true, release!: (value: NotificationPermission) => void;
  const pending = intro.claim(() => active, () => new Promise(resolve => { release = resolve; }));
  assert.equal(await intro.claim(suitable, async () => { assert.fail('no duplicate request'); }), false);
  active = false;
  release('not-determined');
  assert.equal(await pending, false);
  assert.equal(await create().claim(suitable, async () => 'not-determined'), true);
});

test('an unsuitable view or a failed permission read never suggests changing permissions', async t => {
  const create = fixture(t);
  const intro = create();
  assert.equal(await intro.claim(() => false, async () => { assert.fail('stay idle'); }), false);
  assert.equal(await intro.claim(suitable, async () => { throw new Error('synthetic'); }), false);
  assert.equal(await intro.claim(suitable, async () => { assert.fail('wait for manual retry'); }), false);
  assert.equal(await create().claim(suitable, async () => 'not-determined'), true);
});
