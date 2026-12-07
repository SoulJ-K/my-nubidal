import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
const helper = new URL('../scripts/lib/validation-cleanup.mjs', import.meta.url).href;
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'validation-cleanup-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.local'));
  const run = fs.mkdtempSync(path.join(root, '.local/manual-backup-validation-'));
  const outside = path.join(root, 'working-code'); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'source.js'), 'preserve');
  fs.mkdirSync(path.join(run, 'project')); fs.writeFileSync(path.join(run, 'project/app'), 'test copy');
  fs.symlinkSync(outside, path.join(run, 'project/node_modules'));
  fs.symlinkSync(outside, path.join(run, 'external-link'));
  for (const name of ['test.stdout.log', 'test.stderr.log', 'test.result.json', 'ui.png']) fs.writeFileSync(path.join(run, name), name);
  const older = fs.mkdtempSync(path.join(root, '.local/manual-backup-validation-'));
  fs.writeFileSync(path.join(older, 'untouched'), 'older');
  return { root, run, outside, older };
}
function execute(f, tail = '', run = f.run) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import * as fs from 'node:fs';
    import { registerValidationCleanup } from ${JSON.stringify(helper)};
    registerValidationCleanup(${JSON.stringify(f.root)}, ${JSON.stringify(run)});
    ${tail}
  `], { encoding: 'utf8' });
}
for (const [name, tail, status] of [['success', '', 0], ['test failure', 'process.exit(7)', 7], ['exception', "throw new Error('synthetic failure')", 1]]) {
  test(`${name}: remove copies, retain evidence and original exit status`, t => {
    const f = fixture(t); const result = execute(f, tail); assert.equal(result.status, status);
    assert.equal(fs.existsSync(path.join(f.run, 'project')), false);
    assert.equal(fs.existsSync(path.join(f.run, 'external-link')), false);
    assert.equal(fs.readFileSync(path.join(f.outside, 'source.js'), 'utf8'), 'preserve');
    assert.equal(fs.readFileSync(path.join(f.older, 'untouched'), 'utf8'), 'older');
    for (const name of ['test.stdout.log', 'test.stderr.log', 'test.result.json', 'ui.png']) assert.equal(fs.readFileSync(path.join(f.run, name), 'utf8'), name);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.run, 'cleanup.result.json'))).exitCode, status);
  });
}
test('refuse actual backup directory and enclosing .local', t => {
  const f = fixture(t);
  for (const target of [path.join(f.root, '.local'), f.outside]) assert.notEqual(execute(f, '', target).status, 0);
  assert.equal(fs.existsSync(path.join(f.run, 'project/app')), true);
});
test('refuse a run replaced by an external symlink after registration', t => {
  const f = fixture(t);
  const result = execute(f, `fs.renameSync(${JSON.stringify(f.run)}, ${JSON.stringify(f.run+'-saved')}); fs.symlinkSync(${JSON.stringify(f.outside)}, ${JSON.stringify(f.run)});`);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(f.outside, 'source.js'), 'utf8'), 'preserve');
  assert.equal(fs.existsSync(path.join(f.run+'-saved', 'project/app')), true);
});
