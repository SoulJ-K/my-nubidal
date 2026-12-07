import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { OnDeviceInterpretation } from '../src/assistant/on-device-interpretation';
import { MemoService } from '../src/assistant/memos';
import { ReminderService } from '../src/assistant/reminders';
import { TimerService } from '../src/assistant/timer';
import { createPromptWindows } from '../src/main/prompt-window';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-named-timer-fixture-'));
const screenshots = mkdtempSync(path.join(tmpdir(), 'jarvis-named-timer-screens-'));
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
const timeout = setTimeout(() => app.exit(2), 30_000);

app.whenReady().then(async () => {
  app.dock?.hide();
  let stage: 'egg' | 'baby' | 'child' = 'egg';
  let now = new Date(2026, 10, 22, 9).getTime();
  const aiRequests: string[] = [];
  const interpreter = new OnDeviceInterpretation({
    available: async () => true,
    interpret: async input => {
      aiRequests.push(input);
      if (input === '차 3분 부탁') return { status: 'ok', kind: 'timer', normalized: '차 3분 타이머', ask: '' };
      return { status: 'unavailable' };
    },
  }, () => stage === 'child', () => {});
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now },
    () => assert.fail('Native notifications must stay disabled'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {}, { child: () => stage === 'child' });
  const memos = new MemoService(directory, () => now, () => stage === 'child');
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, () => {}, () => stage === 'egg' ? 'egg' : 'baby');
  const panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant, memos, namedTimersAvailable: () => stage !== 'egg', ai: { interpreter, toggle: () => null },
  });
  try {
    await fixture.loadCard();
    const nativeVisible = panels.prompt.isVisible.bind(panels.prompt);
    let visible = false;
    // Exercise the production window, preload and IPC handlers without showing native windows.
    panels.prompt.show = () => { visible = true; };
    panels.prompt.hide = () => { visible = false; panels.prompt.emit('hide'); };
    panels.prompt.focus = () => {};
    panels.prompt.isVisible = () => visible;
    panels.prompt.webContents.setBackgroundThrottling(false);
    panels.prompt.setSize(380, 610);
    const run = <T>(code: string): Promise<T> => panels.prompt.webContents.executeJavaScript(code);
    const until = async (condition: string) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await run(condition)) return;
        await pause(25);
      }
      throw new Error(`Missing screen state: ${condition}`);
    };
    const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const say = (text: string) => run(`(() => {
      const input = document.querySelector('#request');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#timer-form').requestSubmit();
    })()`);
    const status = (message: string) => until(`document.querySelector('#result').textContent.includes(${JSON.stringify(message)})`);
    const cardVisible = '!document.querySelector("#schedule-confirmation").hidden';
    const shot = async (name: string, selector: string) => {
      await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`);
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true);
      const image = await panels.prompt.webContents.capturePage();
      assert.equal(image.isEmpty(), false);
      writeFileSync(path.join(screenshots, name + '.png'), image.toPNG());
    };

    panels.open();
    await say('차 3분');
    await status('아직 못 알아듣는 말');
    assert.equal(await run(cardVisible), false);
    assert.equal(await run('document.querySelector("#named-timer-example").hidden'), true);

    stage = 'baby';
    await run('window.timerPanel.close()');
    panels.open();
    await until('!document.querySelector("#named-timer-example").hidden');
    assert.match(await run<string>('document.querySelector("#named-timer-example").textContent'), /차 3분.*시작/);
    await shot('01-help', '#named-timer-example');

    await say('라면 4분');
    await until(cardVisible);
    assert.equal(await run('document.activeElement.id'), 'schedule-confirm');
    assert.equal(await run('document.querySelector("#schedule-summary").textContent'), '타이머 · 4분\n라면');
    assert.equal(await run('document.querySelector("#schedule-confirm").textContent'), '시작');
    assert.equal(await run('document.querySelector("#schedule-edit").textContent'), '취소');
    assert.equal(timers.records().length, 0);
    await shot('02-confirm', '#schedule-confirmation');
    await click('#schedule-edit');
    await status('타이머 시작을 취소했어요');
    assert.equal(await run(cardVisible), false);
    assert.equal(await run('document.activeElement.id'), 'request');
    assert.equal(timers.records().length, 0);
    await shot('03-cancelled', '#result');

    await say('차 3분');
    await until(cardVisible);
    now += 45_000;
    await run('document.querySelector("#schedule-confirm").click(); document.querySelector("#schedule-confirm").click()');
    await status('타이머를 시작했어요');
    await until(`!(${cardVisible}) && document.querySelector('#timers strong')?.textContent === '차'`);
    assert.deepEqual(timers.views().map(({ title, remainingMs }) => [title, remainingMs]), [['차', 180_000]]);
    await shot('04-started', '#result');

    for (const text of ['정오 휴식 5분', '자정에 약 4분', '격주 운동 20분', '격월 점검 4분', '매년 점검 4분', '두 달 뒤 점검 3분', '3개월 후 점검 3분']) {
      await say(text);
      await status('아직 못 알아듣는 말');
      assert.equal(await run(cardVisible), false, text);
    }
    assert.equal(aiRequests.length, 0);
    await shot('05-unrecognized', '#result');

    stage = 'child';
    for (const text of ['격주 운동 20분', '두 달 뒤 점검 3분']) {
      await say(text);
      await status('아직 못 알아듣는 말');
      assert.equal(await run(cardVisible), false, text);
    }
    assert.deepEqual(aiRequests, ['격주 운동 20분', '두 달 뒤 점검 3분']);
    await say('두 달 뒤 점검 3분 알림');
    await status('몇 주 뒤는');
    assert.equal(await run(cardVisible), false);
    for (const text of ['내일 오후 4시 회의 3분 리마인더', '매주 월요일 오전 9시 운동 알림']) {
      await say(text);
      await until(cardVisible);
      assert.equal(await run('document.querySelector("#schedule-confirm").textContent'), '이 내용으로 등록');
      assert.equal(await run('document.querySelector("#ai-understood").hidden'), true);
    }
    assert.equal(aiRequests.length, 2);

    await say('차 3분 부탁');
    await until(cardVisible);
    assert.equal(await run('document.querySelector("#schedule-confirm").textContent'), '이 내용으로 등록');
    assert.match(await run<string>('document.querySelector("#ai-understood").textContent'), /차 3분 타이머/);
    await click('#schedule-confirm');
    await status('타이머를 저장했습니다');
    assert.equal(aiRequests.at(-1), '차 3분 부탁');
    assert.equal(timers.records().length, 2);
    await say('1분 타이머');
    await status('타이머를 저장했습니다');
    assert.equal(timers.records().length, 3);
    assert.equal(await run(cardVisible), false);
    assert.equal(nativeVisible(), false);
    console.log('PASS: hidden named-timer flow, screenshots at ' + screenshots);
  } finally {
    panels.dispose(); fixture.dispose(); memos.dispose(); schedules.dispose(); timers.dispose();
  }
}).then(() => { clearTimeout(timeout); app.quit(); }).catch(error => {
  console.error(error);
  clearTimeout(timeout);
  app.exit(1);
});
