import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { QueryPhraseService } from '../src/assistant/query-phrases';
import { MemoService } from '../src/assistant/memos';
import { ReminderService } from '../src/assistant/reminders';
import { TaskService } from '../src/assistant/tasks';
import { TimerService } from '../src/assistant/timer';
import { createPromptWindows } from '../src/main/prompt-window';
import { hatchScenes } from '../src/pet/lifecycle';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { TimerRepository } from '../src/storage/timer-repository';
import { createAssistantFixture } from './assistant-fixture';

// Only this temporary profile is used. The Electron window exists for DOM/capture, but never shows or takes focus.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-query-phrase-fixture-'));
const screenshots = mkdtempSync(path.join(tmpdir(), 'jarvis-query-phrase-screens-'));
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
const timeout = setTimeout(() => app.exit(2), 45_000);

app.whenReady().then(async () => {
  app.dock?.hide();
  const lifecycle = new LifecycleRepository(directory, {
    namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true,
  });
  let life = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) life = lifecycle.apply(life.revision, { type: 'witness', scene });
  lifecycle.apply(life.revision, { type: 'name', name: '시험별' });
  lifecycle.close();
  const baby = new BabyLifeRepository(directory);
  const observed = baby.read()!.observedAtMs;
  baby.close();
  let growth = new GrowthRepository(directory, () => observed + 22 * 86_400_000);
  growth.prepareIfReady();
  growth.becomeChild();

  let now = new Date(2026, 10, 18, 9).getTime();
  let child = false;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now },
    report => report('failed'), () => {});
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, undefined, () => {}, { child: () => child });
  const tasks = new TaskService(directory, () => now, () => true, () => {}, () => child);
  const memos = new MemoService(directory, () => now, () => child);
  const phrases = new QueryPhraseService({
    read: () => growth.read(), changeQueryPhrases: change => growth.changeQueryPhrases(change),
  }, () => child, () => now);
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, () => {}, () => 'baby');
  fixture.controller.useTasks(tasks);
  const panels = await createPromptWindows(timers, false, schedules, undefined, {
    ...fixture.assistant, tasks, memos, queryPhrases: phrases,
    today: (question, remainingTasks) => question === undefined ? fixture.controller.todaySnapshot()
      : fixture.controller.todayFor(question, remainingTasks),
  });
  try {
    await fixture.loadCard();
    let visible = false;
    assert.equal(panels.prompt.isVisible(), false);
    panels.prompt.show = () => { visible = true; };
    panels.prompt.hide = () => { visible = false; panels.prompt.emit('hide'); };
    panels.prompt.focus = () => {};
    panels.prompt.isVisible = () => visible;
    panels.prompt.isFocused = () => false;
    panels.prompt.webContents.setBackgroundThrottling(false);
    const run = <T>(code: string): Promise<T> => panels.prompt.webContents.executeJavaScript(code);
    const until = async (condition: string) => {
      for (let index = 0; index < 100; index++) {
        if (await run(condition)) return;
        await pause(25);
      }
      throw new Error(`Missing screen state: ${condition}`);
    };
    const done = () => until('document.querySelector("#timer-form").getAttribute("aria-busy") === "false"');
    const status = (part: string) => until(`document.querySelector('#query-phrase-status').textContent.includes(${JSON.stringify(part)})`);
    const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const shot = async (name: string, selector = '#query-phrases') => {
      await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))');
      assert.equal(await run('document.documentElement.scrollWidth <= innerWidth'), true);
      const image = await panels.prompt.webContents.capturePage();
      assert.equal(image.isEmpty(), false, name);
      writeFileSync(path.join(screenshots, name + '.png'), image.toPNG());
    };
    const preview = async (phrase: string, target: string) => {
      await run(`(() => {
        document.querySelector('#query-phrase').value = ${JSON.stringify(phrase)};
        document.querySelector('#query-phrase-target').value = ${JSON.stringify(target)};
        document.querySelector('#query-phrase-form').requestSubmit();
      })()`);
      await done();
    };
    const say = async (text: string) => {
      await run(`(() => {
        const input = document.querySelector('#request');
        input.value = ${JSON.stringify(text)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#timer-form').requestSubmit();
      })()`);
      await done();
    };
    const today = () => run<string>('document.querySelector("#today-groups").textContent');
    for (const [id, text] of [
      ['today', '오늘 11:00 종이비행기 알림'], ['week', '내일 14:00 종이배 알림'],
      ['next-week', '11월 24일 13:00 연날리기 알림'],
    ]) {
      assert.equal(schedules.preview(id, text).ok, true, text);
      assert.equal(schedules.confirm(id).ok, true, text);
    }
    const addTask = (text: string) => {
      const draft = tasks.ask(text);
      assert.equal(draft?.kind, 'confirm', text);
      if (draft?.kind !== 'confirm') throw Error('Fixture task rejected');
      const reply = tasks.confirm(draft.token);
      assert.ok(reply.ok && reply.created);
      return reply.created.id;
    };
    now -= 86_400_000; addTask('오늘 검정 도화지 추가해 줘'); now += 86_400_000;
    addTask('오늘 분홍 도화지 추가해 줘');
    addTask('11월 26일 하늘색 도화지 추가해 줘');
    assert.equal(tasks.complete(addTask('오늘 흰 도화지 추가해 줘')).ok, true);
    const cancel = tasks.prepare(addTask('오늘 노란 도화지 추가해 줘'), 'cancel');
    assert.ok(cancel.kind === 'confirm' && tasks.confirm(cancel.token).ok);

    panels.open();
    assert.equal(await run('document.querySelector("#query-phrases").hidden'), true);
    assert.equal((await run<{ kind: string }>('window.queryPhrasePanel.preview("종이 브리핑", "오늘 일정")')).kind, 'error');
    child = true; panels.refresh();
    await until('!document.querySelector("#query-phrases").hidden');
    panels.prompt.setSize(380, 610);
    await click('#query-phrases summary');
    await status('아직 가르친 말이 없어요');
    await shot('01-empty');

    for (const conflict of ['오늘은 스케줄', '회의 알림 취소해', '메모해 줘', '간식 먹어', 'Finder 켜', 'Finder 띄워 줘',
      '라면 3분 타이머', '30분 조용히', '이제 괜찮아', '금요일 반복 회의 여섯 시로 옮겨 줄래요']) {
      await preview(conflict, '오늘 일정');
      await status('이미 쓰는 부탁');
    }
    await shot('02-conflict', '#query-phrase-form');
    await preview('종이 브리핑', '오늘 일정');
    await until('!document.querySelector("#query-phrase-confirmation").hidden');
    assert.equal(await run('document.activeElement.id'), 'query-phrase-save');
    assert.equal(phrases.resolve('종이 브리핑'), null);
    await shot('03-preview', '#query-phrase-form');
    await click('#query-phrase-back');
    await say('종이 브리핑');
    assert.equal(await run('document.querySelector("#today-summary").hidden'), true);

    for (const [phrase, target] of [['종이 브리핑', '오늘 일정'], ['연필 브리핑', '이번 주 일정'], ['색종이 목록', '남은 할 일']]) {
      await preview(phrase, target);
      await click('#query-phrase-save');
      await status('가르친 말을 저장했어요');
      assert.equal(await run('document.activeElement.id'), 'request');
      assert.equal(phrases.resolve(phrase), target);
    }
    await shot('04-saved', '#query-phrase-status');
    await say('종이   브리핑？');
    assert.match(await today(), /종이비행기/);
    assert.doesNotMatch(await today(), /종이배/);
    await shot('05-today', '#today-summary');
    await say('연필 브리핑');
    assert.match(await today(), /종이비행기.*종이배/);
    assert.doesNotMatch(await today(), /연날리기/);
    assert.deepEqual(await run("window.todayPanel.read().then(({today}) => today)"),
      await run("window.todayPanel.ask('이번 주 일정')"));
    await shot('06-week', '#today-summary');

    growth.close(); growth = new GrowthRepository(directory);
    assert.equal(phrases.resolve('연필 브리핑'), '이번 주 일정');
    const before = [schedules.records().length, timers.views().length, tasks.records().length];
    await say('색종이 목록');
    assert.match(await today(), /분홍 도화지.*하늘색 도화지.*검정 도화지/);
    assert.doesNotMatch(await today(), /흰 도화지|노란 도화지|종이비행기|종이배/);
    assert.deepEqual([schedules.records().length, timers.views().length, tasks.records().length], before);
    await shot('07-tasks', '#today-summary');
    const read = await run<{ today: { title: string } }>('window.todayPanel.read()');
    assert.equal(read.today.title, '남은 할 일');

    await click('#query-phrase-items li:first-child button');
    await until('document.activeElement.textContent === "그대로 두기"');
    await shot('08-delete-confirm', '#query-phrase-items');
    await click('#query-phrase-items li:first-child button:nth-child(2)');
    assert.equal(phrases.resolve('종이 브리핑'), '오늘 일정');
    await click('#query-phrase-items li:first-child button');
    await click('#query-phrase-items li:first-child button');
    await status('가르친 말을 지웠어요');
    await shot('09-after-delete', '#query-phrase-status');
    await say('종이 브리핑');
    assert.equal(await run('document.querySelector("#today-summary").hidden'), true);
    await say('오늘 뭐 해야 돼?');
    assert.match(await today(), /종이비행기/);
    for (const task of tasks.records().filter(row => row.status === 'pending'))
      assert.equal(tasks.complete(task.id).ok, true);
    await say('색종이 목록');
    await until('document.querySelector("#result").textContent === "남은 할 일이 없어요."');
    assert.equal(await run('document.querySelector("#today-summary").hidden'), true);
    await shot('10-no-tasks', '#timer-form');

    await say('프로젝트 일정?');
    await until('document.querySelector("#result").textContent.includes("날짜로 시작하는 일정 질문")');
    await say('내가 오늘 브리핑이라고 하면 오늘 일정 보여줘');
    await until('!document.querySelector("#query-phrase-confirmation").hidden');
    assert.equal(phrases.resolve('오늘 브리핑'), null);
    await shot('11-teaching-sentence', '#query-phrase-confirmation');
    await click('#query-phrase-back');
    assert.equal(await run('document.activeElement.id'), 'request');
    assert.equal(phrases.resolve('오늘 브리핑'), null);
    for (const [sentence, phrase, heading] of [
      ['내가 오늘 브리핑이라고 하면 오늘 일정 보여줘', '오늘 브리핑', '오늘 한눈에 보기'],
      ['내가 ‘이번 주 브리핑’이라고 하면 이번 주 일정 보여줘', '이번 주 브리핑', '이번 주 한눈에 보기'],
      ['내가 프로젝트 일정이라고 하면 이번 주 일정 보여줘', '프로젝트 일정', '이번 주 한눈에 보기'],
    ]) {
      await say(sentence);
      await until('!document.querySelector("#query-phrase-confirmation").hidden');
      await click('#query-phrase-save');
      await status('가르친 말을 저장했어요');
      assert.equal(await run('document.activeElement.id'), 'request');
      assert.equal(await run('document.querySelector("#request").value'), '');
      for (const ending of ['', '?', '？']) {
        await say(phrase + ending);
        assert.equal(await run('document.querySelector("#today-title").textContent'), heading);
        assert.equal(await run('document.querySelector("#today-summary").hidden'), false);
      }
    }
    await shot('12-learned-question', '#today-summary');
    await say('오늘 일정');
    assert.equal(await run('document.querySelector("#today-title").textContent'), '오늘 한눈에 보기');
    await say('내가 호출이라고 하면 3분 타이머');
    await until('document.querySelector("#result").textContent.includes("표현과 조회를 부탁해")');
    assert.equal(timers.views().length, 0);

    const transient = await run<{ kind: string; token: string }>(
      "window.queryPhrasePanel.preview('구슬 브리핑', '남은 할 일')",
    );
    assert.equal(transient.kind, 'confirm');
    await run('window.timerPanel.close()');
    panels.open();
    assert.equal((await run<{ kind: string }>(`window.queryPhrasePanel.confirm(${JSON.stringify(transient.token)})`)).kind, 'error');
    assert.equal(phrases.resolve('구슬 브리핑'), null);
    console.log('PASS: hidden query-phrase flow, screenshots at ' + screenshots);
  } finally {
    panels.dispose(); fixture.dispose(); tasks.dispose(); memos.dispose(); schedules.dispose(); timers.dispose(); growth.close();
  }
}).then(() => { clearTimeout(timeout); app.quit(); }).catch(error => {
  console.error(error);
  clearTimeout(timeout);
  app.exit(1);
});
