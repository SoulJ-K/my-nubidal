import assert from 'node:assert/strict';
import { app, powerMonitor } from 'electron';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BabyLifeRepository } from '../src/storage/baby-life-repository';
import { QUIET_ATTENTION } from '../src/pet/baby-life';
import { GrowthRepository } from '../src/storage/growth-repository';
import { LifecycleRepository } from '../src/storage/lifecycle-repository';
import { loadOrCreateEgg } from '../src/storage/pet-repository';
import { hatchScenes } from '../src/pet/lifecycle';
import { connectGrowthScene, createPetWindow, refreshBabyPresentation } from '../src/main/windows';
import { createGrowthScene } from '../src/main/growth-scene';
import { TaskService } from '../src/assistant/tasks';
import { PreparationService } from '../src/assistant/preparation';
import type { ScheduleRecord } from '../src/shared/schedule';

// The witnessed growth scene (D-089 (2), D-092 (5)) in a hidden pet window: no OS window is shown or focused.
const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-growth-scene-screen-'));
app.setPath('userData', directory); app.on('window-all-closed', () => {});
app.on('quit', () => { try { rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { console.warn('fixture retained'); } });
process.on('uncaughtException', error => { console.error(error); app.exit(1); });
const timeout = setTimeout(() => app.exit(2), 60000);
const pause = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => Promise<boolean> | boolean, tries = 200) { for (let i = 0; i < tries; i++) { if (await check()) return; await pause(20); } throw new Error('UI_TIMEOUT'); }
const MIN = 60 * 1000, DAY = 24 * 60 * MIN;
app.whenReady().then(async () => {
  app.dock?.hide();
  powerMonitor.getSystemIdleTime = () => 0;
  const lifecycle = new LifecycleRepository(directory, { namePolicy: { trim: true, maxCodePoints: 20 }, developmentTrigger: true });
  let saved = lifecycle.apply(0, { type: 'prepare' });
  for (const scene of hatchScenes) saved = lifecycle.apply(saved.revision, { type: 'witness', scene });
  const named = lifecycle.apply(saved.revision, { type: 'name', name: '자라기' }); lifecycle.close();
  let babyNow = new Date(2026, 9, 20, 12).getTime();
  const baby = new BabyLifeRepository(directory, () => babyNow);
  let growthNow = babyNow + 21 * DAY;
  const growth = new GrowthRepository(directory, () => growthNow);
  assert.notEqual(growth.prepareIfReady()!.readyAtMs, null);
  const identity = loadOrCreateEgg(directory);
  let inputOpened = 0;
  const pet = await createPetWindow(identity, false, () => {}, () => ({ ...identity, name: '자라기', birthColor: named.birthColor }), baby, () => inputOpened++,
    undefined, undefined, undefined, undefined, undefined, () => growth.read()?.stage ?? 'baby');
  pet.webContents.setBackgroundThrottling(false); pet.isVisible = () => true;
  const tasks = new TaskService(directory, () => growthNow);
  const schedules: ScheduleRecord[] = [];
  const preparation = new PreparationService(tasks, () => schedules, () => growth.read()?.stage === 'adult', () => growthNow);
  const random: number[] = [];
  let automatic = false, otherCard = false, elapsed = 0, preparationReads = 0, presentationAllowed = true;
  let cachedGrowth = growth.read();
  let nativeFocus = 0;
  pet.focus = () => { nativeFocus++; };
  const scene = createGrowthScene(pet, growth, { now: () => growthNow, random: () => random.shift() ?? 1, idleSeconds: () => 0,
    elapsed: () => elapsed, automaticState: () => automatic ? cachedGrowth : null,
    adultOffersAllowed: () => !otherCard, focusAdultCards: true, presentationAllowed: () => presentationAllowed,
    openChildGuide: () => inputOpened++,
    preparation: { offer: () => { preparationReads++; return preparation.offer(); },
      answer: (offer, yes) => preparation.answer(offer, yes) },
    // As the app does: life is held awake and unurged while the scene or its card is up.
    changed: () => { cachedGrowth = growth.read(); baby.setAttention(scene.busy() ? { holdLife: true, level: 0, intervalSeconds: 60 } : QUIET_ATTENTION); refreshBabyPresentation(pet); } });
  connectGrowthScene(pet, scene);
  const autoTick = (calm = true, idleSeconds = 0) => scene.tick(false, { calm, idleSeconds });
  const run = (script: string) => pet.webContents.executeJavaScript(script);
  const data = (key: string) => run(`document.querySelector('#egg').dataset.${key} || ''`);
  const click = () => run('(async()=>{ window.petWindow.beginDrag(); await window.petWindow.endDrag(); })()');
  const output = path.resolve('.local/adult-and-birth/growth-screens'); mkdirSync(output, { recursive: true });
  const shot = async (name: string) => writeFileSync(path.join(output, name), (await pet.webContents.capturePage()).toPNG());
  // Widened: wherever the pet stands in the stage (BABY_STAGE body range), the card stays in the window and clears the
  // body, the name tag and the orb while they show. Moves the page's body the way moveBaby does, then puts it back.
  const cardClears = () => run(`(() => {
    const egg = document.querySelector('#egg'), card = document.querySelector('#growth-card'), bad = [];
    const keys = ['--body-x', '--body-y', '--baby-x', '--baby-y'], saved = keys.map(k => egg.style.getPropertyValue(k));
    const place = (x, y) => { [x, y, x - 36, y - 152].forEach((v, i) => egg.style.setProperty(keys[i], v + 'px'));
      egg.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'transform' })); };
    egg.style.transition = 'none';
    for (let x = 8; x <= 308; x += 20) for (let y = 8; y <= 200; y += 4) {
      place(x, y); const c = card.getBoundingClientRect();
      if (c.top < 0 || c.left < 0 || c.bottom > innerHeight || c.right > innerWidth) bad.push(x + ',' + y + ' outside');
      for (const part of ['.shell', '#pet-name', '#emotion-orb']) {
        const el = egg.querySelector(part), r = el.getBoundingClientRect();
        if (!r.height || getComputedStyle(el).opacity === '0') continue;
        if (r.left < c.right && c.left < r.right && r.top < c.bottom && c.top < r.bottom) bad.push(x + ',' + y + ' ' + part);
      }
    }
    keys.forEach((k, i) => egg.style.setProperty(k, saved[i]));
    void egg.getBoundingClientRect(); egg.style.transition = '';
    egg.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'transform' }));
    return bad.slice(0, 8);
  })()`);
  await until(async () => (await run("document.querySelector('#egg').classList.contains('baby-idle')")) === true);

  // 1. The ready day: only the omen; the click opens the input window as usual and nothing is offered.
  assert.equal(scene.menuLabel(), null);
  random.push(0);
  await until(async () => await data('omen') === 'true');
  await pause(500); await shot('1-omen.png');
  await click(); await until(() => inputOpened === 1);
  assert.equal(await run("document.querySelector('#growth-card').hidden"), true);

  // 2. The next day: a click shows the invite card (not the input window), once that day.
  growthNow += DAY;
  assert.equal(scene.menuLabel(), '성장 함께 보기');
  await click(); await until(async () => !(await run("document.querySelector('#growth-card').hidden")));
  assert.equal(inputOpened, 1, 'the invite took the click');
  assert.equal(await run("document.querySelector('#growth-card-text').textContent"), '자라려는 것 같아요.');
  assert.deepEqual(await run("[...document.querySelectorAll('#growth-card button')].filter(b=>!b.hidden).map(b=>b.textContent)"), ['지금 함께 볼게요', '나중에']);
  await pause(200); await shot('2-invite.png');
  assert.deepEqual(await cardClears(), [], 'the invite clears the baby anywhere in the stage');
  const beforeHiding = growth.read();
  presentationAllowed = false; scene.refreshVisibility();
  await until(async () => await run("document.querySelector('#growth-card').hidden"));
  assert.equal(scene.busy(), false, '숨김 중 성장 안내가 식사를 막지 않음');
  assert.equal(scene.click(true), false, '알림 때 나온 펫을 눌러도 성장 안내가 끼어들지 않음');
  assert.deepEqual(growth.read(), beforeHiding, '숨김은 성장 초대 거절이나 장면 완료가 아님');
  await pause(250);
  await shot('2-invite-hidden.png');
  presentationAllowed = true; scene.refreshVisibility();
  await until(async () => !(await run("document.querySelector('#growth-card').hidden")));
  assert.equal(scene.busy(), true, '다시 보이면 보류한 안내를 이어 볼 수 있음');
  await run("document.querySelector('#growth-no').click()");
  await until(async () => await run("document.querySelector('#growth-card').hidden"));
  await click(); await until(() => inputOpened === 2);
  assert.equal(await run("document.querySelector('#growth-card').hidden"), true, 'not again the same day');

  // 3. The menu opens the scene. A sleeping baby is woken first and the scene waits for the wake gesture; a lock after
  //    the first saved step pauses it, and the menu resumes from there.
  babyNow += 46 * MIN;   // past the 45 awake minutes
  await until(async () => await data('life') === 'sleeping', 300);
  await run(`window.__growthSeen = []; new MutationObserver(() => { const d = document.querySelector('#egg').dataset;
    window.__growthSeen.push((d.growthScene || '-') + '/' + d.life + '/' + d.waking); })
    .observe(document.querySelector('#egg'), { attributeFilter: ['data-growth-scene', 'data-life', 'data-waking'] })`);
  assert.equal(scene.open(), true);
  await until(async () => await data('growthScene') === 'curl', 300);
  const seen: string[] = await run('window.__growthSeen');
  const started = seen.findIndex(entry => entry.startsWith('curl/'));
  assert.ok(seen.slice(0, started).some(entry => entry.endsWith('/true')), `the wake gesture played first: ${seen.join(' ')}`);
  assert.match(seen[started], /^curl\/(resting|drowsy)\/false$/, 'the scene starts only once awake');
  await pause(700); await shot('3-curl.png');
  assert.match(await run("getComputedStyle(document.querySelector('#emotion-orb')).translate"), /^(10px|-12px)$/, 'the orb comes to its side');
  await until(() => growth.read()!.scene === 'curl', 300);
  powerMonitor.emit('lock-screen');
  await until(async () => await data('growthScene') === '');
  await pause(1200);
  assert.equal(growth.read()!.scene, 'curl', 'the unseen glow was not saved');
  assert.equal(scene.menuLabel(), '성장 이어보기');
  powerMonitor.emit('unlock-screen');
  assert.equal(scene.open(), true);
  await until(async () => await data('growthScene') === 'glow');
  await pause(500); await shot('4-glow.png');

  // 4. 「빛이 걷힘」 saves the child: the tuft sprouts and the name tag goes; then it looks up and nods.
  await until(() => growth.read()!.stage === 'child', 300);
  await until(async () => await data('growth') === 'child');
  await pause(300); await shot('5-settled.png');
  assert.equal(await run("getComputedStyle(document.querySelector('#pet-name')).display"), 'none');
  await until(async () => await data('growthScene') === 'met');
  await pause(1200); await shot('6-met.png');

  // 5. The new-ability card has one entry to the child guide.
  await until(async () => !(await run("document.querySelector('#growth-card').hidden")), 300);
  assert.match(await run("document.querySelector('#growth-card-text').textContent"), /빠진 시각을 제안하고/);
  assert.deepEqual(await run("[...document.querySelectorAll('#growth-card button')].filter(b=>!b.hidden).map(b=>b.textContent)"),
    ['어린이 안내 시작', '나중에']);
  assert.equal(growth.read()!.scene, 'met');
  await until(async () => await run("getComputedStyle(document.querySelector('#emotion-orb')).opacity") === '1');
  assert.equal(await run("getComputedStyle(document.querySelector('#emotion-orb')).animationName"), 'orb-glint', 'the orb glints once');
  await pause(200); await shot('7-intro.png');
  assert.deepEqual(await cardClears(), [], 'the intro clears the child and its orb anywhere in the stage');
  await run("document.querySelector('#growth-yes').click()");
  await until(() => growth.read()!.scene === 'introduced');
  await until(async () => await run("document.querySelector('#growth-card').hidden"));
  assert.equal(scene.menuLabel(), null);
  assert.equal(inputOpened, 3, 'the welcome button opened the guide once');
  await until(async () => await run("getComputedStyle(document.querySelector('#emotion-orb')).opacity") === '0');
  babyNow += 15 * MIN;   // into the next awake phase, for the picture
  await until(async () => await data('life') !== 'sleeping' && await data('waking') === 'false', 300);
  await pause(300); await shot('8-child.png');
  const bodyColor = () => run("getComputedStyle(document.querySelector('.shell')).backgroundColor");
  const baseColor = await bodyColor();
  assert.equal(await data('birthColor'), named.birthColor);
  growthNow = growth.read()!.childSinceMs! + 14 * DAY - 1;
  automatic = true; autoTick();
  assert.equal(scene.busy(), false);
  growthNow++;
  autoTick(false); autoTick(true, 120);
  otherCard = true; autoTick(); otherCard = false;
  powerMonitor.emit('lock-screen'); autoTick();
  assert.equal(growth.read()?.adultInvitedAtMs, undefined);
  powerMonitor.emit('unlock-screen');
  // Leave the next eligible check to createPetWindow's existing asynchronous life tick.
  await until(async () => await data('growthCard') === 'adult-invite');
  assert.equal(nativeFocus, 0, 'the automatic invite never takes native focus');
  assert.equal(pet.isFocusable(), false);
  assert.equal(await run("document.activeElement.id"), 'growth-no');
  assert.deepEqual(await cardClears(), []);
  await shot('9-adult-invite.png');
  await run("document.querySelector('#growth-no').click()");
  await until(async () => await data('growthCard') === '');
  assert.equal(growth.read()?.stage, 'child');
  autoTick();
  assert.equal(scene.busy(), false, 'a deferred invite never automatically reopens');
  assert.equal(scene.click(true), false);
  assert.equal(scene.menuLabel(), '성체 성장 함께 보기');
  assert.equal(scene.open(), true);
  assert.equal(nativeFocus, 1, 'the explicit menu path may focus the card');
  await until(async () => await data('growthCard') === 'adult-confirm');
  await shot('10-adult-resume.png');
  await run("document.querySelector('#growth-yes').click()");
  await until(async () => await data('growthCard') === 'adult-grown' && await data('growth') === 'adult');
  assert.equal(scene.menuLabel(), null, 'confirming adult growth removes the menu immediately');
  assert.equal(await run("getComputedStyle(document.querySelector('.adult-tuft')).display"), 'block');
  assert.equal(await bodyColor(), baseColor);
  await pause(1300); await shot('11-adult-grown.png');
  assert.deepEqual(await cardClears(), []);
  await run("document.querySelector('#growth-yes').click()");
  await until(async () => await data('growthCard') === '');
  await shot('12-adult-idle.png');
  assert.equal(scene.menuLabel(), null, 'dismissing the completion card does not restore the growth menu');
  autoTick();
  assert.equal(preparationReads, 1, 'an idle adult checks for a candidate on the first safe tick');
  autoTick();
  for (let i = 0; i < 55; i++) { elapsed += 1000; autoTick(); }
  assert.equal(preparationReads, 1, 'an empty board is not scanned each second');
  automatic = false;

  for (const [level, expected] of [[1, 'rgb(222, 185, 176)'], [2, 'rgb(237, 73, 60)'], [0, baseColor]] as const) {
    baby.setAttention({ ...QUIET_ATTENTION, level }); refreshBabyPresentation(pet);
    await until(async () => await bodyColor() === expected);
    assert.equal(await data('birthColor'), named.birthColor);
    await shot(`birth-attention-${level}.png`);
  }
  const nextDay = new Date(growthNow);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(19, 0, 0, 0);
  schedules.push({ id: 'prepared', kind: 'reminder', content: '합성 일정 이름 '.repeat(10).trim(), dueAt: nextDay.getTime(),
    localDateTime: '2026-11-26 19:00', timeZone: 'Asia/Seoul', utcOffsetMinutes: 540,
    createdAt: growthNow, status: 'pending', reason: null, systemDelivery: 'not-requested', appDisplayed: false, recurrence: null });
  for (const accept of [false, true]) {
    const draft = tasks.ask((accept ? '모레 ' : '내일 ') + '긴 준비 문서 '.repeat(15) + '추가해줘');
    assert.ok(draft?.kind === 'confirm');
    const saved = tasks.confirm(draft.token).created!;
    assert.ok(preparation.setLink(saved.id, '', schedules[0].id).ok);
    if (!accept) {
      automatic = true;
      const focusBefore: number = nativeFocus;
      autoTick();
      assert.equal(scene.busy(), false, 'a miss uses the existing tick with a bounded retry');
      elapsed = 60_000;
      otherCard = true; autoTick(); otherCard = false;
      assert.equal(preparationReads, 1);
      autoTick();
      await until(async () => await data('growthCard') === 'preparation');
      assert.equal(nativeFocus, focusBefore, 'an automatic preparation card never takes focus');
      assert.equal(pet.isFocusable(), false);
      assert.equal(preparationReads, 2);
      await pause(180); await shot('17-automatic-preparation.png');
      elapsed += 46_000; autoTick();
      await until(async () => await data('growthCard') === '');
      assert.equal(tasks.record(saved.id)?.date, saved.date, 'expiry writes no task change');
      elapsed += 60_000; autoTick();
      assert.equal(preparationReads, 2, 'the closed automatic card is suppressed for the day');
      assert.equal(scene.busy(), false);
      automatic = false;
    }
    assert.equal(scene.click(true), true);
    await until(async () => await data('growthCard') === 'preparation');
    assert.match(await run("document.querySelector('#growth-preparation-date').textContent"), new RegExp('^' + saved.date + ' → '));
    assert.equal(await run("document.activeElement.id"), 'growth-no');
    assert.deepEqual(await cardClears(), [], 'the preparation card clears the pet anywhere in the stage');
    await shot(accept ? '14-preparation-accept.png' : '13-preparation-offer.png');
    await run(`document.querySelector('#growth-${accept ? 'yes' : 'no'}').click()`);
    await until(async () => await data('growthCard') === '');
    assert.equal(tasks.record(saved.id)?.date === saved.date, !accept);
    const feedback = accept ? '오늘로 옮겼어요' : '그대로 뒀어요';
    await until(async () => String(await run("document.querySelector('#growth-status').textContent")).includes(feedback));
    await pause(180);
    await shot(accept ? '16-preparation-moved.png' : '15-preparation-kept.png');
    assert.equal(scene.click(true), false);
  }
  tasks.dispose();
  console.log('PASS: passive adult and preparation cards, eligibility and scan bounds, explicit choices and dates, birth color and urgency');
  console.log('PASS: growth scene — omen only on the ready day, invite once a day from the next, menu start, lock pauses and resumes from the saved step, child saved as the light clears with the tuft, intro card with the orb out, finished');
  console.log(`SCREENSHOTS:${output}`);
  clearTimeout(timeout); scene.dispose(); growth.close(); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
