import assert from 'node:assert/strict';
import test from 'node:test';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendDiagnosticLine, DIAGNOSTIC_FILE, DIAGNOSTIC_LIMIT, DIAGNOSTIC_ROTATED_FILE } from '../src/main/diagnostics-log';

// 2026-10-23 audit (runtime item 3, data R-3): over the limit the file used to be emptied, losing the lines before an error.
function workspace(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jarvis-diagnostics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, DIAGNOSTIC_FILE), rotated: path.join(dir, DIAGNOSTIC_ROTATED_FILE) };
}
const clock = () => new Date(Date.UTC(2026, 9, 23, 3));
const line = (event: string) => `2026-10-23T03:00:00.000Z ${event}\n`;
/** Append fixed-size lines until the file has reached the limit (the next append rotates). */
function fill(file: string) {
  let n = 0;
  while (lstatSync(file).size < DIAGNOSTIC_LIMIT) appendDiagnosticLine(file, line(`fill_${String(n++).padStart(6, '0')}`), clock);
  return n;
}

test('a new file is created privately and lines append below the limit', t => {
  const w = workspace(t);
  appendDiagnosticLine(w.file, line('app_started'), clock);
  appendDiagnosticLine(w.file, line('app_quit_requested'), clock);
  assert.equal(readFileSync(w.file, 'utf8'), line('app_started') + line('app_quit_requested'));
  assert.equal(lstatSync(w.file).mode & 0o777, 0o600);
  assert.throws(() => lstatSync(w.rotated), /ENOENT/);
});

test('reaching the limit moves the file aside once and starts a new one with a rotation marker; nothing is emptied', t => {
  const w = workspace(t);
  appendDiagnosticLine(w.file, line('app_started'), clock);
  fill(w.file);
  const before = readFileSync(w.file, 'utf8');
  assert.ok(lstatSync(w.file).size >= DIAGNOSTIC_LIMIT);
  appendDiagnosticLine(w.file, line('main_uncaught_exception type=Error'), clock);
  assert.equal(readFileSync(w.rotated, 'utf8'), before, 'the previous file is kept whole, including the startup line');
  assert.equal(readFileSync(w.file, 'utf8'),
    line(`diagnostics_rotated previous=${DIAGNOSTIC_ROTATED_FILE}`) + line('main_uncaught_exception type=Error'));
  assert.equal(lstatSync(w.file).mode & 0o777, 0o600); assert.equal(lstatSync(w.rotated).mode & 0o777, 0o600);
});

test('a second overflow replaces the kept previous file: exactly one predecessor exists', t => {
  const w = workspace(t);
  appendDiagnosticLine(w.file, line('generation_1'), clock); fill(w.file);
  appendDiagnosticLine(w.file, line('generation_2'), clock);
  assert.match(readFileSync(w.rotated, 'utf8'), /^2026.* generation_1\n/);
  fill(w.file);
  appendDiagnosticLine(w.file, line('generation_3'), clock);
  const kept = readFileSync(w.rotated, 'utf8');
  assert.match(kept, /diagnostics_rotated previous=pet-diagnostics\.1\.log\n2026.* generation_2\n/);
  assert.equal(kept.includes('generation_1'), false, 'the older predecessor is gone');
  assert.match(readFileSync(w.file, 'utf8'), /^2026.* diagnostics_rotated .*\n2026.* generation_3\n$/);
  assert.deepEqual(readdirSync(w.dir).sort(), [DIAGNOSTIC_ROTATED_FILE, DIAGNOSTIC_FILE].sort());
});

test('a link at the log name is never written through; a link at the rotated name is replaced, not followed', t => {
  const w = workspace(t);
  const outside = path.join(w.dir, 'outside.txt'); writeFileSync(outside, 'keep');
  symlinkSync(outside, w.file);
  appendDiagnosticLine(w.file, line('app_started'), clock);
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
  rmSync(w.file);
  symlinkSync(outside, w.rotated);
  appendDiagnosticLine(w.file, line('app_started'), clock); fill(w.file);
  appendDiagnosticLine(w.file, line('after_rotation'), clock);
  assert.equal(readFileSync(outside, 'utf8'), 'keep', 'the link target is untouched');
  assert.equal(lstatSync(w.rotated).isSymbolicLink(), false, 'the link itself was replaced by the rotated file');
  assert.match(readFileSync(w.rotated, 'utf8'), /app_started/);
});

test('when the file cannot be moved aside, recording continues in place with a marker instead of stopping', t => {
  const w = workspace(t);
  mkdirSync(w.rotated); // a directory at the rotated name makes rename fail
  appendDiagnosticLine(w.file, line('app_started'), clock); fill(w.file);
  appendDiagnosticLine(w.file, line('still_recorded'), clock);
  assert.equal(readFileSync(w.file, 'utf8'), line('diagnostics_rotate_failed') + line('still_recorded'));
  assert.ok(lstatSync(w.rotated).isDirectory());
});
