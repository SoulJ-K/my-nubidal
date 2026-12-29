import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app, shell } from 'electron';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { resolveInstalledApp } from '../src/main/installed-app';
import { createPromptWindows } from '../src/main/prompt-window';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-child-weekly-'));
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
const timeout = setTimeout(() => app.exit(2), 30_000);

app.whenReady().then(async () => {
  app.dock?.hide();
  let now = new Date(2026, 11, 30, 8).getTime();
  let child = true;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('failed'), () => {}, { child: () => child });
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, () => {}, () => 'baby');
  const tasks = new TaskService(directory, () => now);
  fixture.controller.useTasks(tasks);
  const panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant,
    pages: { read: target => fixture.controller.readPage(target), save: (target, url) => fixture.controller.savePage(target, url) },
    bundles: { readBundle: target => fixture.controller.readBundle(target),
      changeBundle: (target, revision, change) => fixture.controller.changeBundle(target, revision, change) },
    tasks,
  });
  await fixture.loadCard();
  const nativeVisible = panels.prompt.isVisible.bind(panels.prompt);
  let open = false;
  panels.prompt.show = () => { open = true; };
  panels.prompt.focus = () => {};
  panels.prompt.isVisible = () => open;
  panels.prompt.webContents.setBackgroundThrottling(false);
  panels.prompt.setSize(380, 610);
  panels.open();

  const run = (code: string) => panels.prompt.webContents.executeJavaScript(code);
  const say = async (question: string) => {
    await run(`(() => {
      const input = document.querySelector('#request');
      input.value = ${JSON.stringify(question)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#timer-form').requestSubmit();
    })()`);
    await run(`new Promise(resolve => {
      const wait = () => document.querySelector('#timer-form').getAttribute('aria-busy') === 'true'
        ? setTimeout(wait, 10) : resolve();
      wait();
    })`);
  };
  const capture = async (name: string) => {
    assert.equal(nativeVisible(), false);
    const output = process.env.JARVIS_WEEKLY_SCREENS;
    if (!output) return;
    mkdirSync(output, { recursive: true });
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const image = await panels.prompt.webContents.capturePage();
    assert.equal(image.isEmpty(), false);
    writeFileSync(path.join(output, `${name}.png`), image.toPNG());
  };
  const check = async (name: string, expected: string, rows: number) => {
    assert.equal(await run('document.querySelector("#today-weekly-line")?.textContent'), expected);
    assert.equal(await run('document.querySelectorAll("#today-groups [data-today]").length'), rows);
    assert.equal(await run(`(() => {
      const line = document.querySelector('#today-weekly-line');
      line.scrollIntoView({ block: 'center' });
      const text = document.createRange();
      text.selectNodeContents(line);
      const rect = text.getBoundingClientRect();
      return line === line.parentElement.lastElementChild && text.getClientRects().length === 1 &&
        rect.width > 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
        document.documentElement.scrollWidth <= innerWidth;
    })()`), true, name);
    await capture(name);
  };
  const register = (id: string, sentence: string) => {
    assert.equal(schedules.preview(id, sentence).ok, true, sentence);
    assert.equal(schedules.confirm(id).ok, true, sentence);
  };
  const waitFor = async (condition: string) => {
    await run(`new Promise((resolve, reject) => {
      const until = performance.now() + 3000;
      const wait = () => (${condition}) ? resolve()
        : performance.now() > until ? reject(new Error('Weekly card did not update')) : setTimeout(wait, 10);
      wait();
    })`);
  };
  const refreshTo = async (expected: string) => {
    panels.refresh();
    await waitFor(`document.querySelector('#today-weekly-line')?.textContent === ${JSON.stringify(expected)}`);
  };
  const checkReadError = async (message: string, rows: number) => {
    await waitFor(`document.querySelector('#result').textContent.includes(${JSON.stringify(message)})`);
    assert.equal(await run('document.querySelector("#today-summary").hidden'), false);
    assert.equal(await run('document.querySelector("#today-weekly-line") === null'), true);
    assert.equal(await run('document.querySelectorAll("#today-groups [data-today]").length'), rows);
  };

  await say('다음 주에는 뭐 있어?');
  assert.equal(await run('document.querySelector("#today-summary").hidden'), true);
  assert.match(await run('document.querySelector("#result").textContent'), /다음 주 일정이 없어요/);
  const readSchedules = schedules.records.bind(schedules);
  const readFollowups = fixture.followups.records.bind(fixture.followups);
  const readTasks = tasks.records.bind(tasks);
  const failRead = () => { throw new Error('TEST_READ_FAILURE'); };
  schedules.records = failRead;
  await say('이번 주에는 뭐 해야 돼？');
  await checkReadError('알람·리마인더 목록을 갱신하지 못했어요', 0);
  assert.equal(await run('document.querySelector("#result").dataset.tone'), 'error');
  assert.equal(await run('document.querySelector("#request").getAttribute("aria-invalid")'), 'false');
  await run('document.querySelector("#result").scrollIntoView({ block: "center" })');
  await capture('00-read-error');
  schedules.records = readSchedules;
  await refreshTo('일정 0건');
  await check('01-empty', '일정 0건', 0);

  fixture.followups.records = failRead;
  await say('이번 주 일정');
  await checkReadError('일정 목록을 읽지 못했어요', 0);
  fixture.followups.records = readFollowups;
  await refreshTo('일정 0건');

  register('past', '2026-12-30 09:00 합성 지난 알람');
  now = new Date(2026, 11, 31, 8).getTime();
  schedules.tick();
  await refreshTo('일정 1건 · 조회 기간 내 0건');
  await check('02-outside-only', '일정 1건 · 조회 기간 내 0건', 1);
  register('repeat', '매일 09:00 합성 확인 리마인더');
  await say('이번주 스케줄 보여줘!');
  await check('03-most', '일정 2건 · 기간 내 최다 목요일 (1건)', 2);
  register('boundary', '2027-01-01 00:00 합성 경계 알람');
  const tie = '일정 3건 · 기간 내 공동 최다 목·금 각 1건';
  await refreshTo(tie);
  await check('04-tie', tie, 3);

  schedules.records = failRead;
  panels.refresh();
  await checkReadError('알람·리마인더 목록을 갱신하지 못했어요', 3);
  schedules.records = readSchedules;
  await refreshTo(tie);
  tasks.records = failRead;
  panels.refresh();
  await checkReadError('할 일을 읽지 못했어요', 3);
  tasks.records = readTasks;
  await refreshTo(tie);

  await say('오늘 일정');
  assert.equal(await run('document.querySelector("#today-weekly-line") === null'), true);
  child = false;
  await say('이번 주 일정');
  assert.equal(await run('document.querySelector("#today-weekly-line") === null'), true);
  assert.equal(await run('document.querySelectorAll("#today-groups [data-today]").length'), 3);
  assert.equal(await run('document.querySelector("[data-occurrence-jump]")'), null);
  child = true;
  register('next', '2027-01-04 00:00 합성 다음 주 알람');
  await say('다음 주 뭐 있어?');
  assert.equal(await run('document.querySelector("#today-weekly-line") === null'), true);
  assert.equal(await run('document.querySelectorAll("#today-groups [data-today]").length'), 1);
  assert.match(await run('document.querySelector("#result").textContent'), /다음 주 예정 1/);
  await run('document.querySelector("#today-summary").scrollIntoView({ block: "center" })');
  await capture('05-next-week');

  const repeat = schedules.records().find(row => row.recurrence)!;
  const past = schedules.records().find(row => row.id === 'past')!;
  const target = { kind: repeat.kind, id: repeat.id };
  register('same-name', '오늘 09:00 합성 확인 리마인더');
  const repeatKey = `${repeat.kind}:${repeat.id}`;
  const jump = (key: string) => `document.querySelector('[data-today="' + ${JSON.stringify(key)} + '"] [data-occurrence-jump]')`;
  const article = (key: string) => `Array.from(document.querySelectorAll('article[data-occurrence]')).find(row =>
    JSON.parse(row.dataset.occurrence).slice(0, 2).join(':') === ${JSON.stringify(key)})`;
  const clickJump = (key: string) => run(`(() => { const button = ${jump(key)}; button.focus(); button.click(); })()`);
  const focused = (key: string, section: string) =>
    waitFor(`document.activeElement === ${article(key)} && document.activeElement.parentElement.id === ${JSON.stringify(section)}`);
  const stale = async (key: string) => {
    await clickJump(key);
    await waitFor("document.querySelector('#result').textContent.includes('이 알림 회차가 바뀌었거나 목록에서 사라졌어요')");
    assert.equal(await run('document.activeElement.id'), 'today-title');
  };

  await say('다음 주 뭐 있어?');
  await clickJump('alarm:next');
  await focused('alarm:next', 'timers');
  await run(`${jump('alarm:next')}.focus()`);
  assert.equal(schedules.cancel('next').ok, true);
  panels.refresh();
  await waitFor("document.activeElement.id === 'today-title' && document.querySelector('#today-groups').textContent.includes('다음 주 일정이 없어요')");
  panels.refresh();
  assert.equal(await run('document.querySelector("#today-summary").hidden'), false);
  register('next-focus', '2027-01-04 10:00 합성 다음 주 초점 알람');
  await say('다음 주 일정');
  await clickJump('alarm:next-focus');
  await focused('alarm:next-focus', 'timers');
  assert.equal(schedules.cancel('next-focus').ok, true);
  panels.refresh();
  await waitFor("document.activeElement.id === 'today-title' && !document.querySelector('#today-summary').hidden");
  await say('오늘은 뭐 해야 돼?');
  assert.equal(await run(`Boolean(${jump(repeatKey)}) && Boolean(${jump('reminder:same-name')})`), true);
  for (const [key, cue] of [[repeatKey, '반복 (매일)'], ['reminder:same-name', '일회성']]) {
    const button = jump(key);
    assert.ok((await run(`${button}.closest('li').textContent`)).includes(cue));
    const label = await run(`${button}.getAttribute('aria-label')`);
    assert.ok(label.includes(cue) && label.includes('합성 확인') && label.includes('09:00') && label.includes('목록에서 보기'));
  }
  await run(`window.oldJump = ${jump(repeatKey)}; window.oldJump.focus();`);
  register('unrelated-focus', '오늘 11:00 합성 초점 검사 알람');
  panels.refresh();
  await waitFor(`!window.oldJump.isConnected && document.activeElement === ${jump(repeatKey)}`);
  assert.equal(schedules.cancel('unrelated-focus').ok, true);
  panels.refresh();
  await waitFor(`!${jump('alarm:unrelated-focus')} && document.activeElement === ${jump(repeatKey)}`);
  await run(`${jump(repeatKey)}.scrollIntoView({ block: 'center' })`);
  await capture('06-summary-jump');
  await clickJump('reminder:same-name');
  await focused('reminder:same-name', 'timers');
  await clickJump(repeatKey);
  await focused(repeatKey, 'timers');
  await capture('07-upcoming-focus');
  const focusBox = await run(`(() => {
    const row = document.activeElement;
    const rect = row.querySelector('strong').getBoundingClientRect();
    return { outline: getComputedStyle(row).outlineStyle, top: rect.top, bottom: rect.bottom, height: innerHeight };
  })()`);
  assert.equal(focusBox.outline, 'solid');
  assert.ok(focusBox.top >= 0 && focusBox.bottom <= focusBox.height, JSON.stringify(focusBox));
  assert.equal(await run('document.querySelectorAll("[data-summary-focus]").length'), 1);
  await clickJump(`${past.kind}:${past.id}`);
  await focused(`${past.kind}:${past.id}`, 'schedules');
  await capture('08-past-focus');

  schedules.records = failRead;
  await clickJump(repeatKey);
  await waitFor("document.querySelector('#result').textContent.includes('알림 목록을 확인하지 못했어요')");
  assert.equal(await run('document.activeElement.id'), 'today-title');
  await capture('09-jump-read-error');
  schedules.records = readSchedules;
  assert.equal(schedules.cancel('same-name').ok, true);
  await stale('reminder:same-name');
  await capture('10-jump-stale');
  assert.equal(await run(`Boolean(${jump(repeatKey)})`), true);

  const url = 'https://example.invalid/synthetic';
  assert.equal(fixture.controller.savePage(target, url).ok, true);
  const expectedOpens = [url];
  if (process.platform === 'darwin') {
    const bundle = path.join(directory, 'Synthetic.app');
    mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents/Info.plist'), `<?xml version="1.0"?>
      <plist version="1.0"><dict>
      <key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleIdentifier</key><string>com.example.jarvis-synthetic</string>
      <key>CFBundleExecutable</key><string>synthetic</string>
      </dict></plist>`);
    writeFileSync(path.join(bundle, 'Contents/MacOS/synthetic'), '', { mode: 0o755 });
    const appLink = await resolveInstalledApp(bundle);
    assert.ok(appLink);
    const current = fixture.controller.readBundle(target)!;
    assert.equal(fixture.controller.changeBundle(target, current.details.revision,
      { app: JSON.stringify({ ...appLink, version: randomUUID() }) }).ok, true);
    expectedOpens.push(appLink.path);
  }
  const opened: string[] = [];
  // Intercept at the OS boundary so the fixture never launches a browser or app.
  shell.openExternal = async value => { opened.push(value); };
  shell.openPath = async value => { opened.push(value); return ''; };
  await say('오늘 스케줄');
  await clickJump(repeatKey);
  await waitFor(`document.activeElement.dataset.occurrence && document.activeElement.querySelector('[data-repeat-time]')`);
  assert.deepEqual(opened, []);
  await run("document.activeElement.querySelector('[data-repeat-time]').click()");
  assert.equal(await run('document.querySelector("#repeat-time-editor").open'), true);
  await run('document.querySelector("#repeat-time-close").click()');
  await clickJump(repeatKey);
  await waitFor(`document.activeElement.dataset.occurrence && document.activeElement.querySelector('.page-actions button')`);
  await run("document.activeElement.querySelector('[data-bundle-open], .page-actions button').click()");
  await waitFor(`Array.from(${article(repeatKey)}.querySelectorAll('.page-status')).some(status => status.textContent.includes('요청했어요'))`);
  assert.deepEqual(opened, expectedOpens);
  if (process.platform === 'darwin') {
    await run(`${article(repeatKey)}.querySelector('[data-bundle-manage]').click()`);
    await waitFor(`document.querySelector('#bundle-editor').open && document.querySelector('#bundle-auto-open').checked`);
    await run("document.querySelector('#bundle-auto-open').click()");
    await waitFor(`document.querySelector('#bundle-status').textContent.includes('껐어요')`);
    assert.equal(fixture.controller.readBundle(target)?.details.autoOpen, false);
    await capture('repeat-web-off');
    await run("document.querySelector('#bundle-close').click()");
    assert.deepEqual(opened, expectedOpens);
  }
  const edit = schedules.previewRepeatTime({ ...target, dueAt: repeat.dueAt, clock: '09:15', scope: 'once' });
  assert.ok(edit.ok);
  assert.equal(schedules.changeRepeatTime(edit.plan).ok, true);
  await stale(repeatKey);
  assert.equal(await run(`Boolean(${jump(repeatKey)})`), true, 'same ID has a new occurrence time');

  await clickJump(repeatKey);
  await focused(repeatKey, 'timers');
  const pendingKey = await run('document.activeElement.dataset.occurrence');
  await run('window.scrollTo(0, 0)');
  assert.equal(await run("document.querySelector('#schedules').getBoundingClientRect().top > innerHeight"), true);
  now = new Date(2026, 11, 31, 9, 15).getTime();
  schedules.tick(); fixture.controller.sync();
  panels.refresh();
  await focused(repeatKey, 'schedules');
  await waitFor(`(() => {
    const { top, bottom } = document.activeElement.querySelector('strong').getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  })()`);
  const firstRingKey = await run('document.activeElement.dataset.occurrence');
  assert.equal(firstRingKey, pendingKey, 'the same occurrence keeps its focus as the first ring moves to the past list');
  await capture('14-auto-move-to-past');
  assert.equal(fixture.followups.notYet(target, 0, 300_000), true);
  await stale(repeatKey);
  await clickJump(repeatKey);
  await focused(repeatKey, 'timers');
  await capture('11-waiting-focus');
  now += 300_000;
  fixture.followups.tick();
  await stale(repeatKey);
  await clickJump(repeatKey);
  await focused(repeatKey, 'schedules');
  const secondRingKey = await run('document.activeElement.dataset.occurrence');
  assert.deepEqual(JSON.parse(firstRingKey).slice(0, 3), JSON.parse(secondRingKey).slice(0, 3));
  assert.notEqual(firstRingKey, secondRingKey, 'first and second rings share a schedule ID and original due time');
  await capture('13-fired-again-focus');
  assert.equal(fixture.followups.done(target, 1), true);
  await stale(repeatKey);
  assert.equal(await run(`Boolean(${jump(repeatKey)})`), false);

  const nextRepeat = schedules.records().find(row => row.recurrence && row.status === 'pending')!;
  assert.notEqual(nextRepeat.id, repeat.id);
  await say('이번 주에는 뭐 있어?');
  await clickJump(`${nextRepeat.kind}:${nextRepeat.id}`);
  await focused(`${nextRepeat.kind}:${nextRepeat.id}`, 'timers');
  await capture('12-weekly-next-occurrence');
  if (process.platform === 'darwin') {
    await run("document.activeElement.querySelector('[data-bundle-manage]').click()");
    await waitFor("document.querySelector('#bundle-editor').open");
    assert.equal(await run("document.querySelector('#bundle-auto-open').checked"), false, 'next occurrence keeps the setting');
    await run("document.querySelector('#bundle-close').click()");
  }
  const nextKey = `${nextRepeat.kind}:${nextRepeat.id}`;
  await waitFor(`${article(nextKey)}?.querySelector('[data-repeat-time]')?.textContent === '반복 변경'`);
  await run(`${article(nextKey)}.querySelector('[data-repeat-time]').click()`);
  await waitFor("document.querySelector('#repeat-time-editor').open && document.querySelector('#repeat-day-pattern').value === '0123456'");
  assert.equal(await run("document.querySelector('#repeat-time-clock').value"), '09:00');
  assert.equal(await run("document.querySelector('#repeat-time-scope').value"), 'series');
  await run(`(() => {
    const scope = document.querySelector('#repeat-time-scope');
    scope.value = 'once'; scope.dispatchEvent(new Event('change'));
  })()`);
  assert.equal(await run("document.querySelector('#repeat-day-controls').hidden"), true);
  await run(`(() => {
    const scope = document.querySelector('#repeat-time-scope');
    scope.value = 'series'; scope.dispatchEvent(new Event('change'));
    const pattern = document.querySelector('#repeat-day-pattern');
    pattern.value = '06'; pattern.dispatchEvent(new Event('change'));
    document.querySelector('#repeat-time-clock').value = '11:40';
    document.querySelector('#repeat-time-save').click();
  })()`);
  await waitFor("document.querySelector('#repeat-time-summary').textContent.includes('2027-01-02 11:40')");
  assert.equal(schedules.recurrences()[0].label, '매일');
  await run("document.querySelector('#repeat-time-save').click()");
  await waitFor("!document.querySelector('#repeat-time-editor').open && document.activeElement.matches('[data-repeat-time]')");
  const weekend = schedules.records().find(row => row.recurrence && row.status === 'pending')!;
  assert.equal(weekend.localDateTime, '2027-01-02 11:40');
  assert.equal(weekend.recurrence?.label, '주말');
  assert.equal(weekend.recurrence?.id, nextRepeat.recurrence?.id);
  if (process.platform === 'darwin') assert.equal(fixture.controller.readBundle({id: weekend.id, kind: weekend.kind})?.details.autoOpen, false);
  await run('window.timerPanel.close()');
  await waitFor("document.querySelector('#today-summary').hidden");

  clearTimeout(timeout);
  console.log('PASS hidden current-week card: empty, outside dates, midnight, tie, read failures and recovery, next week unchanged');
  console.log('PASS hidden occurrence navigation: distinguishable button names, focus after automatic refresh and list moves, stale rounds, existing edit and link controls');
  panels.dispose();
  fixture.dispose();
  timers.dispose();
  schedules.dispose();
  tasks.dispose();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
