import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { ReminderService } from '../src/assistant/reminders';
import { TimerService } from '../src/assistant/timer';
import { NotificationIntroduction } from '../src/main/notification-introduction';
import { createNotificationGuidance } from '../src/main/notification-guidance';
import { createPromptWindows } from '../src/main/prompt-window';
import type { NotificationPermission } from '../src/shared/notification-guidance';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-guidance-screen-'));
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
const timeout = setTimeout(() => app.exit(2), 30000);

app.whenReady().then(async () => {
  app.dock?.hide();
  if (!app.isPackaged) assert.equal(await createNotificationGuidance().read(), 'unavailable');
  const out = path.resolve('out/notification-guidance-screens');
  mkdirSync(out, { recursive: true });
  const now = () => new Date(2026, 10, 19, 10).getTime();
  let stage: 'egg' | 'baby' = 'egg';
  let reads = 0, opens = 0;
  let status: NotificationPermission = 'not-determined';
  let failRead = false, failOpen = false;
  let settleRead: (() => void) | undefined;
  let delayRead = false;
  const timers = new TimerService(new TimerRepository(directory), { wall: now, monotonic: now }, report => report('unsupported'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), now, undefined, () => {});
  const fixture = createAssistantFixture(directory, timers, schedules, now, () => {}, () => stage);
  const panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant,
    notificationGuidance: {
      available: () => stage === 'baby',
      introduction: new NotificationIntroduction(directory),
      async read() {
        reads++;
        if (failRead) throw new Error('SYNTHETIC_READ_FAILURE');
        if (delayRead) await new Promise<void>(resolve => { settleRead = resolve; });
        return status;
      },
      async openSettings() { opens++; return !failOpen; },
    },
  });
  const contents = panels.prompt.webContents;
  contents.setBackgroundThrottling(false);
  let visible = false;
  panels.prompt.show = () => { visible = true; };
  panels.prompt.hide = () => { visible = false; };
  panels.prompt.isVisible = () => visible;
  panels.prompt.focus = () => {};
  const run = <T = unknown>(source: string): Promise<T> => contents.executeJavaScript(source);
  const wait = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (source: string) => {
    for (let attempt = 0; attempt < 80; attempt++) { if (await run(source)) return; await wait(); }
    throw new Error(`Screen did not settle: ${source}`);
  };
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const shot = async (name: string) => {
    await run('document.querySelector("#notification-guidance").scrollIntoView({block:"center"})');
    await wait();
    writeFileSync(path.join(out, name + '.png'), (await contents.capturePage()).toPNG());
  };
  const guide = 'document.querySelector("#notification-guidance")';
  const textShows = (value: string) => until(`document.querySelector('#notification-status').textContent.includes(${JSON.stringify(value)})`);
  try {
    assert.equal(await run('window.notificationGuidance.openSettings()'), false, 'hidden window cannot open settings');
    panels.open();
    await until(`${guide}.hidden`);
    assert.equal(await run('window.notificationGuidance.read()'), 'unavailable');
    await assert.rejects(panels.notice.webContents.executeJavaScript('window.notificationGuidance.openSettings()'));
    assert.deepEqual([reads, opens], [0, 0]);

    await click('#close');
    stage = 'baby'; panels.open();
    await until('!document.querySelector("#settings-introduction").hidden');
    assert.equal(reads, 1);
    assert.equal(await run(`${guide}.hidden`), true, 'ordinary input does not show the settings disclosure');
    await click('#settings-introduction-decline');
    await click('#close');
    panels.open();
    await wait(1100);
    assert.equal(await run('document.querySelector("#settings-introduction").hidden'), true);
    assert.deepEqual([reads, opens], [1, 0]);

    status = 'denied';
    panels.openSettings();
    await until(`!${guide}.hidden`);
    await shot('01-settings-closed');
    await click('#notification-guidance summary');
    await textShows('꺼져 있었어요');
    assert.equal(reads, 2);
    assert.equal(opens, 0, 'disclosure does not open OS settings');
    assert.ok(await run(`${guide}.textContent.includes("집중 모드나 방해금지")`));
    await shot('02-denied');

    const states = [
      ['allowed', '허용되어 있었어요', '04-allowed'],
      ['not-determined', '정해지지 않았어요', '05-not-determined'],
      ['unavailable', '확인할 수 없어요', '06-unavailable'],
      ['error', '읽지 못했어요', '07-error'],
    ] as const;
    delayRead = true;
    for (const [value, label, image] of states) {
      const count: number = reads;
      status = value;
      await click('#notification-recheck');
      if (delayRead) {
        await textShows('확인 중');
        await shot('03-reading');
        await click('#notification-recheck');
        assert.equal(reads, count + 1, 'no overlapping reads');
        settleRead!(); delayRead = false;
      }
      await textShows(label);
      assert.equal(reads, count + 1);
      if (value === 'unavailable' || value === 'error') {
        assert.equal(await run('document.querySelector("#notification-summary").textContent'), '');
      }
      await shot(image);
    }
    failRead = true;
    await click('#notification-recheck'); await textShows('읽지 못했어요');
    failRead = false;
    status = 'allowed';
    await click('#notification-recheck');
    await textShows('확인 중…');
    await shot('10-fast-recheck-reading');
    await textShows('허용되어 있었어요');
    await shot('11-fast-recheck-allowed');

    assert.equal(opens, 0);
    await click('#notification-settings');
    const feedback = 'document.querySelector("#notification-settings-feedback").textContent';
    await until(`${feedback}.includes('돌아오면')`);
    await shot('08-settings-opened');
    failOpen = true;
    await click('#notification-settings');
    await until(`${feedback}.includes('열 수 없어요')`);
    assert.equal(opens, 2);
    panels.prompt.setContentSize(380, 460);
    assert.ok(await run('document.documentElement.scrollWidth <= window.innerWidth'));
    await shot('09-settings-failure-narrow');

    await run('document.querySelector("#notification-close").focus(); document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape",bubbles:true}))');
    await until(`!${guide}.open && document.activeElement.tagName === 'SUMMARY'`);
    assert.equal(visible, true);
    console.log('PASS: notification guidance is one-time, settings-only permission states, manual recheck, dismiss/reopen, settings allow/deny, sender rules, narrow layout');
  } finally {
    panels.dispose(); fixture.dispose(); timers.dispose(); schedules.dispose();
  }
  clearTimeout(timeout);
  app.quit();
}).catch(error => {
  console.error(error);
  clearTimeout(timeout);
  app.exit(1);
});
