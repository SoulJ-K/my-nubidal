import assert from 'node:assert/strict';
import { app } from 'electron';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { TimerService } from '../src/assistant/timer';
import { TimerRepository } from '../src/storage/timer-repository';
import { ReminderService } from '../src/assistant/reminders';
import { ScheduleRepository } from '../src/storage/schedule-repository';
import { FollowupService } from '../src/assistant/followup';
import { FollowupRepository } from '../src/storage/followup-repository';
import { PanelController } from '../src/assistant/panel-controller';
import type { ProposalSettings } from '../src/assistant/move-proposal';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { hatchScenes } from '../src/pet/lifecycle';
import { createPetWindow, refreshBabyPresentation } from '../src/main/windows';
import { createPromptWindows } from '../src/main/prompt-window';
import { createResultCardWindow } from '../src/main/result-card-window';

// The child's first suggestion (D-089) on the real card page, in hidden windows: no OS window is shown or focused.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-proposal-screen-'));
app.setPath('userData', directory); app.on('window-all-closed', () => {});
app.on('quit', () => { try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn('fixture retained'); } });
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const timeout = setTimeout(() => app.exit(2), 45000);
const pause = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean>) { for (let i = 0; i < 150; i++) { if (await check()) return; await pause(20); } throw new Error('UI_TIMEOUT'); }
const MIN = 60_000;
app.whenReady().then(async () => {
  app.dock?.hide();
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let saved = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) saved = lifecycle.apply(saved.revision, { type: 'witness', scene });
  lifecycle.apply(saved.revision, { type: 'name', name: '제안시험' });
  let now = new Date(2026, 9, 16, 10).getTime();
  const baby = new BabyLifeRepository(directory, () => now); const identity = loadOrCreateEgg(directory);
  const pet = await createPetWindow(identity, false, () => {}, () => ({ ...identity, name: '제안시험' }), baby);
  pet.webContents.setBackgroundThrottling(false);
  const card = await createResultCardWindow(pet);
  let joined: PanelController; let panels: Awaited<ReturnType<typeof createPromptWindows>>; let refreshing = false;
  const refresh = () => { if (!joined || !panels || refreshing) return; refreshing = true;
    try { joined.sync(); baby.setAttention(joined.attention()); refreshBabyPresentation(pet); panels.refresh(); card.refresh(joined.state().card !== null); } finally { refreshing = false; } };
  const timers = new TimerService(new TimerRepository(directory), { wall: () => now, monotonic: () => now }, report => report('failed'), refresh);
  const schedules = new ReminderService(new ScheduleRepository(directory), () => now, (_row, report) => report('shown'), refresh);
  const followups = new FollowupService(new FollowupRepository(directory), () => now, refresh);
  joined = new PanelController(timers, schedules, followups, () => 'baby', refresh, async () => ({ ok: false, message: 'x' }), () => now);
  let settings: ProposalSettings | null = { on: true, since: 0 };
  joined.allowProposals(() => settings);
  panels = await createPromptWindows(timers, true, schedules, () => null, { card: card.win, cardPage: card.page,
    api: { read: async () => joined.state(), action: a => joined.action(a), submitTimer: async (id, text, mode, replace) => joined.submitTimer(id, text, mode, replace),
      editPreview: async (t, i) => joined.editPreview(t, i), applyEdit: (t, k) => joined.applyEdit(t, k), snack: () => joined.snack() },
    today: question => question === undefined ? joined.todaySnapshot() : joined.todayFor(question),
    proposals: on => settings ? (settings = { on, since: now }, on ? '다시 먼저 제안할게요.' : '알겠어요. 먼저 제안하지 않을게요.') : null });
  const crun = (source: string) => card.win.webContents.executeJavaScript(source);
  const prun = (source: string) => pet.webContents.executeJavaScript(source);
  const run = (source: string) => panels.prompt.webContents.executeJavaScript(source);
  card.win.webContents.setBackgroundThrottling(false); panels.prompt.webContents.setBackgroundThrottling(false);
  let cardVisible = false; card.win.showInactive = () => { cardVisible = true; }; card.win.hide = () => { cardVisible = false; };
  card.win.isVisible = () => cardVisible; pet.isVisible = () => true;
  let promptVisible = false; panels.prompt.show = () => { promptVisible = true; }; panels.prompt.hide = () => { promptVisible = false; };
  panels.prompt.focus = () => {}; panels.prompt.isVisible = () => promptVisible;
  const output = path.resolve('.local/proposal-screens'); mkdirSync(output, { recursive: true });
  const shot = async (name: string) => writeFileSync(path.join(output, name), (await card.win.webContents.capturePage()).toPNG());

  const ringTwiceDeferred = async (id: string, text: string) => {
    assert.equal(schedules.preview(id, text).ok, true); assert.equal(schedules.confirm(id).ok, true);
    now = Math.max(now, schedules.records().find(r => r.id === id)!.dueAt + 10_000); schedules.tick(); refresh();
    now += 2 * MIN; refresh();
    for (let round = 0; round < 2; round++) {
      await until(() => crun(`document.querySelector('#card-title').textContent!=='' && document.body.dataset.round===${JSON.stringify(String(round))}`));
      await crun("document.querySelector('#later').click();document.querySelector('[data-minutes=\"5\"]').click()");
      await until(async () => followups.records().find(r => r.id === id)!.notYetCount === round + 1);
      now += 5 * MIN; followups.tick(); refresh();
    }
    await until(() => crun("document.body.dataset.round==='2' && !document.querySelector('#proposal').hidden"));
  };

  // 1. The suggestion line under the usual three answers, tomorrow at the item's own time first.
  await ringTwiceDeferred('r', '오늘 오전 10시 5분 약 먹기 리마인더');
  assert.equal(await crun("document.querySelector('.proposal-line').textContent"), '아예 다른 때로 옮길까요?');
  assert.deepEqual(await crun("[...document.querySelectorAll('#proposal button')].map(b=>b.textContent)"), ['내일 10:05', '직접 정하기', '괜찮아요']);
  assert.equal(await crun("document.querySelector('#answers').hidden"), false, 'the usual answers stay');
  assert.equal(await crun(`(() => {const all=[...document.querySelectorAll('#answers button, #proposal button')].map(b=>b.getBoundingClientRect());
    return all.every(b=>b.width>0&&b.left>=0&&b.right<=innerWidth)&&document.documentElement.scrollWidth<=innerWidth;})()`), true, 'every button fits');
  await pause(300); await shot('1-proposal.png');
  assert.ok(card.win.getBounds().height > 160, 'the card grew for the extra line');

  // 2. The pet glances up once; reduced motion is handled in CSS.
  writeFileSync(path.join(output, '2a-pet-before.png'), (await pet.webContents.capturePage()).toPNG());
  pet.webContents.send('baby:proposal');
  await until(() => prun("document.querySelector('#egg').dataset.proposal==='true'"));
  await pause(450);
  writeFileSync(path.join(output, '2b-pet-glance.png'), (await pet.webContents.capturePage()).toPNG());
  await until(() => prun("document.querySelector('#egg').dataset.proposal===undefined"));

  // 3. 직접 정하기: the typed time is read back before anything moves; 돌아가기 restores the card.
  await crun("document.querySelector('#move-custom').click()");
  assert.equal(await crun("document.querySelector('#answers').hidden && document.querySelector('#proposal').hidden && !document.querySelector('#move-form').hidden"), true);
  await pause(200); await shot('3-move-form.png');
  const before = schedules.records().length;
  await crun("document.querySelector('#move-input').value='내일 오후 3시';document.querySelector('#move-form').requestSubmit()");
  await until(() => crun("!document.querySelector('#move-confirm').hidden"));
  assert.match(await crun("document.querySelector('#card-result').textContent"), /내일 15:00으로 옮길까요\? 아직 바꾸지 않았어요/);
  assert.equal(schedules.records().length, before, 'nothing moved yet');
  await pause(200); await shot('4-move-check.png');
  await crun("document.querySelector('#move-input').value='매일 오전 9시';document.querySelector('#move-input').dispatchEvent(new Event('input'));document.querySelector('#move-form').requestSubmit()");
  await until(() => crun("document.querySelector('#card-result').textContent.includes('반복')"));
  assert.equal(await crun("document.querySelector('#move-confirm').hidden"), true, 'a refused time cannot be confirmed');
  await crun("document.querySelector('#move-back').click()");
  assert.equal(await crun("!document.querySelector('#answers').hidden && !document.querySelector('#proposal').hidden"), true);

  // 4. 괜찮아요: the item stays, the card keeps only its usual answers.
  await crun("document.querySelector('#decline').click()");
  await until(() => crun("document.querySelector('#proposal').hidden && document.querySelector('#card-result').textContent.includes('그대로')"));
  assert.equal(await crun("document.querySelector('#answers').hidden"), false);
  assert.equal(followups.records().find(r => r.id === 'r')!.proposal?.answer, 'declined');
  await pause(300); await shot('5-declined.png');
  await crun("document.querySelector('#done').click()");
  await until(async () => followups.records().find(r => r.id === 'r')!.status === 'done');
  now += 10_000; refresh(); await until(async () => !cardVisible);

  // 5. 내일 같은 시각 on a second item: a new pending alarm, the card closes and urgency ends.
  await ringTwiceDeferred('a', '오늘 오전 10시 40분 보고서 알람');
  assert.equal(joined.attention().level, 2);
  await crun("document.querySelector('#move-tomorrow').click()");
  await until(async () => followups.records().find(r => r.id === 'a')!.proposal?.answer === 'moved');
  refresh(); await until(async () => !cardVisible);
  assert.equal(joined.attention().level, 0); assert.equal(joined.attention().holdLife, false);
  assert.ok(schedules.records().some(r => r.content === '보고서' && r.status === 'pending' && r.localDateTime === '2026-10-17 10:40'));

  // 6. 「제안 그만」 in the input window turns it off for the child; before the child stage it is not understood.
  panels.open(); await until(() => run("document.activeElement.id==='request'"));
  const say = async (text: string) => {
    await run(`document.querySelector('#request').value=${JSON.stringify(text)};document.querySelector('#request').dispatchEvent(new Event('input',{bubbles:true}))`);
    await run("document.querySelector('#timer-form').requestSubmit()");
    await until(() => run("document.querySelector('#request').value==='' || document.querySelector('#request').getAttribute('aria-invalid')==='true'"));
    await pause(100);
    return run("document.querySelector('#result').textContent");
  };
  assert.match(await say('제안 그만'), /먼저 제안하지 않을게요/); assert.equal(settings?.on, false);
  assert.match(await say('제안 다시 해 줘'), /다시 먼저 제안할게요/); assert.equal(settings?.on, true);
  settings = null;
  assert.match(await say('제안 그만'), /아직 못 알아듣는 말이에요/);
  console.log(`PASS: child suggestion line, glance, custom time read-back and refusal, decline, move tomorrow releasing urgency, input on/off and baby refusal`);
  console.log(`SCREENSHOTS:${output}`);
  clearTimeout(timeout); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
