import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TimerRepository } from '../src/storage/timer-repository';
import { AppleCalendarService } from '../src/assistant/apple-calendar';
import type { CalendarEvent } from '../src/shared/apple-calendar';
import { TimerService } from '../src/assistant/timer';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { ReminderService } from '../src/assistant/reminders';
import { createAssistantFixture } from './assistant-fixture';
import { createPromptWindows } from '../src/main/prompt-window';

// The child's missing-time requests (D-091 ①) on the real input page, in a hidden window: nothing is shown or focused.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-child-time-'));
app.setPath('userData', directory); app.on('window-all-closed', () => {});
app.on('quit', () => { try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn('fixture retained'); } });
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const timeout = setTimeout(() => app.exit(2), 45000);
app.whenReady().then(async () => {
  app.dock?.hide();
  let now = new Date(2026, 9, 16, 10).getTime();
  const stage = { child: true };
  let panels: Awaited<ReturnType<typeof createPromptWindows>>;
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), () => panels?.refresh());
  const repository = new ScheduleRepository(directory);
  const schedules = new ReminderService(repository, () => now, (_row, report) => report('failed'), () => panels?.refresh(),
    { child: () => stage.child });
  const fixture = createAssistantFixture(directory, timers, schedules, () => now, () => panels?.refresh());
  const sent: CalendarEvent[] = [];
  const calendar = new AppleCalendarService(directory, { icloud: {
    list: async () => [{ provider: 'icloud', id: 'test', sourceId: 'fixture', source: 'iCloud', name: '시험 달력' }],
    save: async delivery => { sent.push(delivery.event); return 'saved'; },
  } }, (key, event) => event.kind === 'timed' && schedules.oneTimeRecord(key.slice('schedule-'.length))?.dueAt === event.at);
  const calendars = await calendar.connect('icloud');
  assert.ok('token' in calendars && await calendar.select(calendars.token, 0, true));
  panels = await createPromptWindows(timers, false, schedules, undefined, { ...fixture.assistant,
    appleCalendar: { service: calendar, available: () => true, child: () => true } });
  await fixture.loadCard();
  let visible = false;
  panels.prompt.show = () => { visible = true; }; panels.prompt.hide = () => { visible = false; };
  panels.prompt.focus = () => {}; panels.prompt.isVisible = () => visible; panels.prompt.isFocused = () => false;
  panels.prompt.webContents.setBackgroundThrottling(false);
  const run = (code: string) => panels.prompt.webContents.executeJavaScript(code);
  const settle = () => run('new Promise(resolve => { const tick = () => document.querySelector("#timer-form").getAttribute("aria-busy") === "true" ? setTimeout(tick, 20) : setTimeout(resolve, 80); setTimeout(tick, 30); })');
  const say = async (text: string) => {
    await run(`(() => { const el=document.querySelector('#request'); el.value=${JSON.stringify(text)}; el.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#timer-form').requestSubmit(); })()`);
    await settle();
    return run('document.querySelector("#result").textContent') as Promise<string>;
  };
  const summary = () => run('document.querySelector("#schedule-summary").textContent') as Promise<string>;
  const output = path.resolve('.local/child-time-screens'); mkdirSync(output, { recursive: true });
  const shot = async (name: string, selector: string) => {
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`); await settle();
    writeFileSync(path.join(output, name), (await panels.prompt.webContents.capturePage()).toPNG());
  };
  panels.open(); await settle();

  // 1. A date alone: the card shows 20일 오전 9시 with a time field set to 09:00; nothing is stored yet.
  assert.match(await say('20일 병원 알려줘'), /오전 9시로 채웠어요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), false);
  assert.match(await summary(), /2026-10-20/); assert.match(await summary(), /병원/);
  assert.equal(await run('document.querySelector("#schedule-filled").hidden'), false);
  assert.equal(await run('document.querySelector("#schedule-time").value'), '09:00');
  assert.equal(await run('document.activeElement.id'), 'schedule-confirm', 'Enter still registers the shown card');
  assert.equal(schedules.views().length, 0);
  assert.equal(await run(`(() => { const r=document.querySelector('#schedule-filled').getBoundingClientRect(); return r.width>0 && r.right<=innerWidth && document.documentElement.scrollWidth<=innerWidth; })()`), true);
  await shot('1-filled-9am.png', '#timer-form');
  panels.prompt.setSize(380, 610); await settle();
  assert.equal(await run(`(() => { const r=document.querySelector('#schedule-time').getBoundingClientRect(); return r.width>0 && r.right<=innerWidth && document.documentElement.scrollWidth<=innerWidth; })()`), true, 'the narrowest window keeps the time row');
  await shot('1b-filled-9am-narrow.png', '#schedule-confirmation');
  panels.prompt.setSize(460, 610); await settle();

  const setClock = (value: string) => run(`document.querySelector('#schedule-time').value=${JSON.stringify(value)}`);
  const register = async () => { await run("document.querySelector('#schedule-confirm').click()"); await settle(); };
  await register();
  assert.equal(schedules.views()[0].localDateTime, '2026-10-20 09:00');
  assert.equal(sent.length, 0, 'an unchecked confirmation saves only in the pet');

  // An invalid edit stays open. Confirm the corrected time twice across midnight on the original date.
  await say('내일 책 반납 테스트 알려줘');
  assert.equal(await run("document.querySelector('#schedule-time-apply')"), null);
  assert.match(await run("document.querySelector('#schedule-calendar-name').textContent"), /시험 달력/);
  assert.equal(await run("document.querySelector('#schedule-add-calendar').checked"), false);
  await run("document.querySelector('#schedule-add-calendar').click()");
  for (const value of ['', '25:61']) {
    await setClock(value); await register();
    assert.equal(await run("document.querySelector('#schedule-clock-error').hidden"), false);
    assert.equal(await run('document.activeElement.id'), 'schedule-time');
    assert.equal(schedules.records().length, 1);
  }
  await shot('2a-invalid.png', '#schedule-confirmation');
  const insert = repository.insert;
  repository.insert = () => { throw new Error('fixture: write failed'); };
  await setClock('14:00'); await register();
  repository.insert = insert;
  assert.match(await run("document.querySelector('#result').textContent"), /저장 여부를 확인하지 못했습니다/);
  assert.equal(schedules.records().length, 1);
  assert.equal(sent.length, 0);
  const beforeMidnight = now;
  now = new Date(2026, 9, 17, 0, 5).getTime();
  await setClock('15:00');
  await run("document.querySelector('#schedule-time').dispatchEvent(new Event('input'))");
  await shot('2b-edited.png', '#schedule-confirmation');
  await run("document.querySelector('#schedule-confirm').click(); document.querySelector('#schedule-confirm').click()");
  await settle();
  const stored = new ScheduleRepository(directory);
  const rows = stored.all().filter(row => row.content === '책 반납 테스트');
  stored.close();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].localDateTime, '2026-10-17 15:00');
  assert.equal(rows[0].dueAt, new Date(2026, 9, 17, 15).getTime());
  assert.equal(await run(`window.schedulePanel.confirm(${JSON.stringify(rows[0].id)}, '15:00').then(reply => reply.ok)`), true);
  assert.equal(schedules.records().length, 2);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { kind: 'timed', title: rows[0].content, at: rows[0].dueAt, timeZone: rows[0].timeZone });
  await shot('2c-saved.png', '#result');
  now = beforeMidnight;

  // 3. A passed 9시 (16일 is today, 10:00) asks as before, with no card.
  assert.match(await say('16일 병원 알려줘'), /^16일 몇 시인가요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);

  // 4. 「회의 끝나면」: the child asks when it ends, clears the input for the answer, then shows the card for that time.
  assert.match(await say('회의 끝나면 알려줘'), /^몇 시에 끝나요\?/);
  assert.equal(await run('document.querySelector("#request").value'), '');
  assert.equal(await run('document.querySelector("#request").placeholder'), '끝나는 시각 (예: 오후 4시)');
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  assert.equal(await run('document.querySelector("#result").dataset.tone'), 'info', 'a question, not an error');
  assert.equal(await run('document.querySelector("#request").getAttribute("aria-invalid")'), 'false');
  await shot('3-asks-end-time.png', '#timer-form');
  await say('오후 4시');
  assert.equal(await run('document.querySelector("#request").value'), '오후 4시 회의 끝나면 알려줘', 'the joined sentence stays for 수정하기');
  assert.match(await summary(), /2026-10-16 16:00/); assert.match(await summary(), /회의 끝나면/);
  assert.equal(await run('document.querySelector("#request").placeholder'), '예: 내일 오후 7시에 퇴실체크 알람해줘');
  await shot('4-end-time-card.png', '#timer-form');
  await run('document.querySelector("#schedule-edit").click()'); await settle();

  // 5. A spoken hour after the question still needs 오전·오후; the choice keeps the whole sentence.
  await say('회의 끝나면 알려줘');
  assert.match(await say('11시'), /오전·오후 중 어느 때인가요/);
  assert.deepEqual(await run('[...document.querySelectorAll("#schedule-choices button")].map(b=>b.textContent)'), ['오전 11:00', '오후 11:00']);
  await run('document.querySelectorAll("#schedule-choices button")[1].click()'); await settle();
  assert.match(await summary(), /2026-10-16 23:00/);
  await run('document.querySelector("#schedule-edit").click()'); await settle();

  // 6. Closing the input forgets the question: a lone time afterwards is an incomplete request again.
  await say('회의 끝나면 알려줘');
  await run('document.querySelector("#close").click()'); await settle();
  panels.open(); await settle();
  assert.match(await say('오후 4시'), /알람인지 리마인더인지/);

  // 8. A weekday (D-094, Friday 10:00): the nearest one with the date spelled out; today's passed time offers next week as one button;
  //    without a time it is filled like a date; 금요일마다 is 매주 금.
  assert.match(await say('화요일 오후 3시 회의 알람'), /^10월 20일\(화\)로 읽었어요/);
  assert.match(await summary(), /2026-10-20 15:00/); assert.match(await summary(), /회의/);
  await shot('6-weekday-card.png', '#timer-form');
  await run('document.querySelector("#schedule-edit").click()'); await settle();
  assert.match(await say('금요일 오전 9시 회의 알람'), /다음 주 금요일로 할까요/);
  assert.deepEqual(await run('[...document.querySelectorAll("#schedule-choices button")].map(b=>b.textContent)'), ['다음 주 금요일 09:00']);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  await shot('7-weekday-next-week.png', '#timer-form');
  await run('document.querySelectorAll("#schedule-choices button")[0].click()'); await settle();
  assert.match(await summary(), /2026-10-23 09:00/);
  await run('document.querySelector("#schedule-edit").click()'); await settle();
  assert.match(await say('월요일 병원 알려줘 캘린더는 필요 없어'), /^10월 19일\(월\)로 읽었어요\. 시각을 말하지 않아/);
  assert.equal(await run('document.querySelector("#schedule-time").value'), '09:00');
  await shot('8-weekday-filled.png', '#timer-form');
  await setClock('15:30'); await register();
  assert.ok(schedules.views().some(row => row.localDateTime === '2026-10-19 15:30'));
  assert.match(await say('금요일마다 오후 5시 주간 보고 리마인더'), /반복 규칙/);
  assert.match(await summary(), /↻ 매주 금 17:00/);
  await shot('9-weekday-repeat.png', '#timer-form');
  await run('document.querySelector("#schedule-edit").click()'); await settle();

  // 7. The baby keeps asking 몇 시인가요 for both, with no card, no time field and no cleared input.
  stage.child = false;
  assert.match(await say('20일 병원 알려줘'), /^20일 몇 시인가요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  assert.match(await say('회의 끝나면 알려줘'), /^몇 시인가요/);
  assert.equal(await run('document.querySelector("#request").value'), '회의 끝나면 알려줘');
  await shot('5-baby-asks-time.png', '#timer-form');
  // The baby refuses a weekday and unread day words instead of reading them as today (D-094).
  assert.match(await say('화요일 오후 3시 회의 알람'), /^요일로 말한 날은 아직 못 알아들어요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  await shot('10-baby-weekday.png', '#timer-form');
  assert.match(await say('금요일마다 오후 5시 주간 보고 리마인더'), /「매주 금요일」처럼 적어 주세요/);
  assert.match(await say('글피 오후 3시 회의 알람'), /^「글피」처럼 말한 날은 아직 못 알아들어요/);
  assert.equal(await run('document.querySelector("#schedule-confirmation").hidden'), true);
  assert.equal(schedules.views().length, 3, 'only the confirmed card was stored');
  assert.equal(sent.length, 1, 'calendar exclusion survives the edit');
  calendar.dispose();
  console.log('PASS: child fills 20일 오전 9시 with a time field, commits the edited time once, asks 몇 시에 끝나요 and joins the answer, forgets on close, reads weekdays with the date spelled out; baby unchanged and refuses weekdays');
  console.log(`SCREENSHOTS:${output}`);
  clearTimeout(timeout); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
