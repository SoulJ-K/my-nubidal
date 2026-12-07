function renderChildSnooze(shape: ChildSnoozeShape | null) {
  const root = document.documentElement;
  document.querySelector('#snooze-body')?.remove();
  if (!shape) { delete root.dataset.childSnooze; return; }
  const body = document.querySelector<HTMLElement>('#egg .shell')!.cloneNode(true) as HTMLElement;
  body.id = 'snooze-body';
  body.style.setProperty('--snooze-scale', String(shape.scale));
  body.style.left = `${shape.left}px`;
  body.style.top = `${shape.top}px`;
  document.querySelector('main')!.append(body);
  root.dataset.childSnooze = '';
}

if (location.hash === '#child-snooze-copy') {
  const values = new URLSearchParams(location.search);
  renderChildSnooze({ scale: Number(values.get('scale')), left: Number(values.get('left')), top: Number(values.get('top')) });
} else startPet();

function startPet() {
const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const sendMotionPreference = () => window.babyLife.setReducedMotion(motionPreference.matches);
sendMotionPreference();
motionPreference.addEventListener('change', sendMotionPreference);
window.addEventListener('unload', () => motionPreference.removeEventListener('change', sendMotionPreference), { once: true });
const egg = document.querySelector<HTMLButtonElement>('#egg')!;
const wifiNotice = document.querySelector<HTMLElement>('#wifi-notice')!;
const babyShell = egg.querySelector<HTMLElement>('.shell')!;
let wifiFollowFrame: number | undefined;
let babyName = '아기';
// Identity comes from the app-owned store, never generated or persisted by the page.
window.petWindow.snapshot().then(pet => {
  egg.dataset.petId = pet.petId;
  egg.dataset.stage = pet.stage;
  if (pet.stage === 'baby') {
    document.documentElement.dataset.stage = 'baby';
    egg.classList.add('baby-idle');
    egg.title = '클릭: 입력창 · 드래그: 이동';
    babyName = pet.name ?? '아기';
    updateBabyLabel();
    document.querySelector('#pet-name')!.textContent = pet.name ?? '';
    document.querySelector('main')!.setAttribute('aria-label', '누비달 아기');
  }
}).catch(() => {
  egg.disabled = true;
  egg.setAttribute('aria-label', '알 정보를 불러오지 못했습니다. 앱을 다시 실행해 주세요.');
});
let activePointer: number | undefined;
let hovering = false;
let lastRevision = -1;

function renderBrain(state: import('../shared/pet-state').EggSnapshot) {
  // A delayed initial read must not overwrite a more recent state notification.
  if (state.revision <= lastRevision) return;
  lastRevision = state.revision;
  egg.dataset.behavior = state.behavior;
  egg.classList.toggle('reacting', state.behavior === 'reacting');
  egg.classList.toggle('soothed', state.behavior === 'soothed');
  if (state.behavior !== 'idle') document.querySelector('#save-status')!.textContent = '';
}
const unsubscribeBrain = window.petBrain.subscribe(renderBrain);
void window.petBrain.read().then(renderBrain).catch(() => {
  console.error('알 상태를 불러오지 못했습니다.');
});
window.addEventListener('unload', unsubscribeBrain, { once: true });

function syncHover(x: number, y: number) {
  const hit = Boolean(document.elementFromPoint(x, y)?.closest('#egg, #food, #hatch-overlay form, #hatch-overlay button, [data-pet-interactive]'));
  if (hovering !== hit) {
    hovering = hit;
    window.petWindow.hover(hit);
  }
}

window.addEventListener('pointermove', event => {
  if (foodPointer !== undefined) return;
  if (activePointer !== undefined) {
    if (event.pointerId === activePointer) window.petWindow.moveDrag();
  }
  else syncHover(event.clientX, event.clientY);
});
document.documentElement.addEventListener('pointerleave', () => {
  if (activePointer !== undefined || foodPointer !== undefined) return;
  hovering = false;
  window.petWindow.hover(false);
});
egg.addEventListener('pointerdown', event => {
  if (event.button !== 0 || activePointer !== undefined || foodPointer !== undefined) return;
  event.preventDefault();
  activePointer = event.pointerId;
  egg.setPointerCapture(event.pointerId);
  egg.classList.add('pressed');
  window.petWindow.beginDrag();
});
window.addEventListener('pointerup', async event => {
  if (event.pointerId !== activePointer) return;
  activePointer = undefined;
  if (egg.hasPointerCapture(event.pointerId)) egg.releasePointerCapture(event.pointerId);
  egg.classList.remove('pressed', 'stroking');
  await window.petWindow.endDrag();
  // Main resets click-through after each gesture; force the current hover to resync.
  hovering = false;
  syncHover(event.clientX, event.clientY);
});
function cancelGesture() {
  if (activePointer === undefined) return;
  activePointer = undefined;
  egg.classList.remove('pressed', 'stroking');
  hovering = false;
  window.petWindow.cancelDrag();
}
const unsubscribeNativeDrag = window.petWindow.onNativeDragReset(() => {
  const pointer=activePointer; activePointer=undefined; hovering=false;
  if(pointer!==undefined && egg.hasPointerCapture(pointer)) egg.releasePointerCapture(pointer);
  egg.classList.remove('pressed','stroking');
});
window.addEventListener('unload',unsubscribeNativeDrag,{once:true});
egg.addEventListener('pointercancel', cancelGesture);
egg.addEventListener('lostpointercapture', cancelGesture);
window.addEventListener('blur', cancelGesture);
window.addEventListener('contextmenu', event => event.preventDefault());

const unsubscribeSave = window.petWindow.onSaveFailed(() => {
  document.querySelector('#save-status')!.textContent = '돌봄을 저장하지 못했어요. 다시 시도해 주세요.';
});
window.addEventListener('unload', unsubscribeSave, { once: true });

const unsubscribeReady = window.petWindow.onStrokeReady(() => {
  if (activePointer !== undefined) egg.classList.add('stroking');
});
window.addEventListener('unload', unsubscribeReady, { once: true });

const food = document.querySelector<HTMLButtonElement>('#food')!;
const sleepSymbol = document.querySelector<HTMLElement>('#sleep-symbol')!;
// Clear the finished roll so leaving orb play does not replay it.
document.querySelector<HTMLElement>('#emotion-orb')!.addEventListener('animationend', event => {
  if (event.animationName.startsWith('orb-shift')) delete (event.currentTarget as HTMLElement).dataset.roll;
});
let babyRevision = -1;
let babyState: import('../pet/baby-life').BabyPresentation | null = null;
let foodPointer: number | undefined;
let foodStart = { x: 0, y: 0 };
let foodMoved = false;
let feeding = false;
let babySaveFailed = false;
let activeMealId: string | undefined;
let displayedBabyPosition = { x: 36, y: 152 };
const wakeMotion = new BabyWakeMotion(() => { if (babyState) renderBaby(babyState); });
let entrancePending = false;
const entranceEyes: SVGGElement[] = [];
function playEntrance() {
  if (!entrancePending || !babyState) return;
  entrancePending = false;
  if (motionPreference.matches) return;
  const overhead = babyShell.getBoundingClientRect().top;
  babyShell.style.setProperty('--entrance-height', `${Math.min(26, Math.max(0, overhead - 12))}px`);
  const face = babyShell.querySelector<SVGSVGElement>('.child-face')!;
  const eyes = face.querySelector('.child-eyes')!;
  for (const side of ['left', 'right']) {
    const layer = document.createElementNS(face.namespaceURI, 'g') as SVGGElement;
    layer.setAttribute('class', `entrance-eye ${side}`);
    layer.append(eyes.cloneNode(true));
    face.append(layer);
    entranceEyes.push(layer);
  }
  egg.dataset.entrance = 'true';
}
function clearEntrance() {
  entrancePending = false;
  delete egg.dataset.entrance;
  babyShell.style.removeProperty('--entrance-height');
  for (const eye of entranceEyes.splice(0)) eye.remove();
}
const unsubscribeEntrance = window.petWindow.onEntrance(show => {
  clearEntrance();
  if (!show) return;
  entrancePending = true;
  playEntrance();
});
const endEntrance = (event: AnimationEvent) => {
  if (event.target !== babyShell || event.animationName !== 'pet-entrance-body') return;
  // A queued event from an interrupted entrance must not clear a new one.
  if (babyShell.getAnimations().some(animation => animation instanceof CSSAnimation &&
      animation.animationName === event.animationName && animation.playState === 'running')) return;
  clearEntrance();
};
babyShell.addEventListener('animationend', endEntrance);
babyShell.addEventListener('animationcancel', endEntrance);
window.addEventListener('unload', unsubscribeEntrance, { once: true });
function moveBaby(position: { x: number; y: number }) {
  displayedBabyPosition = position;
  egg.style.setProperty('--body-x', `${position.x}px`);
  egg.style.setProperty('--body-y', `${position.y}px`);
  egg.style.setProperty('--baby-x', `${position.x - 36}px`);
  egg.style.setProperty('--baby-y', `${position.y - 152}px`);
  const shadow = document.querySelector<HTMLElement>('.shadow')!;
  shadow.style.setProperty('--baby-x', `${position.x - 36}px`);
  shadow.style.setProperty('--baby-y', `${position.y - 152}px`);
  placeGrowthCard();
}
function updateBabyLabel() {
  const state = babyState;
  const activity = !state ? '' : wakeMotion.active ? '잠에서 깨어나고 있습니다' :
    state.behavior === 'sleeping' ? '자고 있습니다' :
    state.behavior === 'drowsy' ? '졸려 꾸벅이고 있습니다' :
    state.behavior === 'approaching' ? '먹이로 다가가고 있습니다' :
    state.behavior === 'eating' ? '먹이를 먹고 있습니다' :
    state.social.motion === 'away' ? '잠시 거리를 두고 있습니다' :
    state.reunion ? '반가워하는 모습입니다' :
    state.social.motion === 'bounce' ? '기쁜 모습입니다' :
    state.social.motion === 'tilt' ? '궁금해하는 모습입니다' :
    state.social.motion === 'chase' ? '커서를 따라 놀고 있습니다' :
    state.social.motion === 'play-orb' ? '구슬을 가지고 놀고 있습니다' : '쉬고 있습니다';
  const opens = egg.dataset.morning?.startsWith('-') ? '저녁에 남은 할 일 목록을' :
    egg.dataset.morning ? '오늘 한눈에 보기를' : '입력창을';
  egg.setAttribute('aria-label', `${babyName}${activity ? `, ${activity}` : ''}${state && !state.social.accepting ? ', 지금은 혼자 있고 싶어합니다' : ''}${state?.attention.level ? ', 남은 일을 챙기고 있습니다' : ''}. 클릭하면 ${opens} 열고, 드래그하면 이동합니다.`);
}
function renderBaby(state: import('../pet/baby-life').BabyPresentation | null) {
  if (!state || state.revision < babyRevision) return;
  const firstFrame = babyRevision < 0;
  babyRevision = state.revision;
  if (state.attentionAct || babyState?.attentionAct) hovering = false;
  // Compatibility for an older main caller; integration should use refreshBabyPresentation.
  state = { ...state, position: state.position ?? displayedBabyPosition };
  babyState = state;
  if (state.quiet && wifiNotice.textContent) clearWifiNotice();
  if (state.quiet) {
    delete egg.dataset.proposal;
    delete egg.dataset.morning;
    delete egg.dataset.omen;
  }
  document.documentElement.dataset.stage = 'baby';
  // Keep the first painted baby frame the same color as the hatch body.
  if (firstFrame) babyShell.style.transition = 'none';
  egg.dataset.birthColor = state.birthColor ?? '';
  egg.classList.add('baby-idle');
  const waking = wakeMotion.observe(state.behavior);
  egg.dataset.waking = String(waking);
  egg.dataset.life = waking ? 'resting' : state.behavior;
  egg.dataset.dayPeriod = state.dayPeriod;
  egg.dataset.mealDeferred = String(state.mealDeferred);
  egg.dataset.dragging = String(state.dragging ?? false);
  egg.dataset.attention = String(state.attention.level);
  egg.dataset.attentionAct = state.attentionAct ?? '';
  // D-089 (4): the child's ask. Food is drawn to the right of a body in the left half of the window.
  egg.dataset.ask = state.ask ?? '';
  egg.dataset.foodSide = state.position.x < 210 ? 'right' : 'left';
  egg.style.setProperty('--attention-scale', String(1 + state.attention.level / 10));
  document.querySelector<HTMLElement>('.shadow')!.dataset.approaching = String(!waking && state.behavior === 'approaching');
  // Wake presents first; the latest meal, distance or return expression follows.
  const reunion = Boolean(!waking && state.reunion && (state.behavior === 'resting' || state.behavior === 'drowsy') && state.social.motion !== 'away');
  egg.dataset.reunion = String(reunion);
  const snapPlacement = firstFrame || !state.meal && (displayedBabyPosition.x !== state.position.x || displayedBabyPosition.y !== state.position.y);
  if (snapPlacement) {
    const shadow = document.querySelector<HTMLElement>('.shadow')!;
    egg.style.transition = 'none'; shadow.style.transition = 'none';
    moveBaby(state.position);
    void egg.getBoundingClientRect();
    // Leave transition disabled until all position and social offsets are committed below.
  }
  if (waking) {
    // Keep the body at its sleeping location until the brief wake movement ends.
    egg.style.setProperty('--social-x', '0px');
  } else if (state.dragging) {
    egg.style.setProperty('--social-x', '0px');
    moveBaby(state.position);
  } else if (state.meal) {
    if (activeMealId !== state.meal.id) {
      activeMealId = state.meal.id;
      const remaining = Math.max(0, state.meal.approachMs - state.meal.progressMs);
      egg.style.setProperty('--approach-ms', `${remaining}ms`);
      document.querySelector<HTMLElement>('.shadow')!.style.setProperty('--approach-ms', `${remaining}ms`);
      moveBaby(state.position);
      // Commit the start frame before moving. This also resumes a meal after a page reload.
      void egg.getBoundingClientRect();
      if (state.meal.kind !== 'snack') moveBaby({ x: state.meal.x - 66, y: state.meal.y - 78 });
    }
  } else {
    activeMealId = undefined;
    if (displayedBabyPosition.x !== state.position.x || displayedBabyPosition.y !== state.position.y) moveBaby(state.position);
  }
  if (!waking) {
    const socialStep = state.behavior === 'resting' || state.behavior === 'drowsy' ?
      state.social.motion === 'away' ? 18 : state.social.motion === 'near' ? -8 :
        state.social.motion === 'chase' ? (egg.dataset.direction === 'left' ? -14 : 14) : 0 : 0;
    egg.style.setProperty('--social-x', `${state.dragging || state.attentionAct || state.position.x < 18 || state.position.x > 290 ? 0 : socialStep}px`);
  }
  if (foodPointer === undefined) {
    food.hidden = !state.offerId && !state.meal;
    food.disabled = Boolean(state.meal) || feeding || state.attention.holdLife;
    food.style.left = `${(state.meal?.x ?? Math.max(22, Math.min(398, state.position.x < 210 ? state.position.x + 170 : state.position.x - 66))) - 22}px`;
    food.style.top = `${(state.meal?.y ?? Math.max(22, Math.min(278, state.position.y + 60))) - 22}px`;
  }
  food.dataset.eating = String(!waking && state.behavior === 'eating');
  const chewProgress = !waking && state.meal ? Math.max(0, Math.min(1,
    (state.meal.progressMs - state.meal.approachMs) / state.meal.chewMs)) : 0;
  food.style.setProperty('--food-bite', String(1 - chewProgress * .9));
  sleepSymbol.hidden = state.behavior !== 'sleeping';
  updateBabyLabel();
  egg.dataset.social = waking ? 'quiet' : state.social.motion;
  const orb = document.querySelector<HTMLElement>('#emotion-orb')!;
  orb.hidden = false;
  orb.dataset.orbId = state.social.orb?.id ?? '';
  const expression = state.social.orb?.expression ?? 'quiet';
  // D-092: the child shows feelings with its eyes and keeps the orb put away; growing up in view sprouts the tuft once.
  const growth = state.growth ?? 'baby';
  if (egg.dataset.growth !== growth) {
    if ((egg.dataset.growth === 'baby' && growth === 'child') ||
        (egg.dataset.growth === 'child' && growth === 'adult')) sproutTuft();
    egg.dataset.growth = growth;
    placeGrowthCard();
    document.querySelector('main')!.setAttribute('aria-label', growth === 'adult' ? '누비달 성체' : growth === 'child' ? '누비달 어린이' : '누비달 아기');
  }
  egg.dataset.face = growth === 'baby' ? '' : egg.dataset.life === 'sleeping' ? 'sleep' : expression;
  // Alternate two identical keyframes so back-to-back changes restart the roll.
  if (growth === 'baby' && orb.dataset.expression && orb.dataset.expression !== expression) orb.dataset.roll = orb.dataset.roll === 'a' ? 'b' : 'a';
  orb.dataset.expression = expression;
  orb.dataset.refusing = String(!state.social.accepting);
  orb.dataset.play = String(!waking && state.social.motion === 'play-orb');
  const position = displayedBabyPosition;
  // Place the orb beside the feet. Choose the roomy side at an edge and keep a
  // stable per-pet preference in the middle; the name owns the above/below row.
  const scale = 1 + state.attention.level / 10;
  const insetX = (104 - 64 * scale) / 2;
  const preferredRight = [...(state.social.orb?.id ?? '')].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 2 === 0;
  const leftX = position.x + insetX - 40;
  const rightX = position.x + 104 - insetX + (state.social.motion === 'play-orb' ? 32 : 18);
  const useRight = leftX < 28 || rightX <= 394 && preferredRight;
  orb.style.left = `${Math.max(28, Math.min(394, useRight ? rightX : leftX)) - position.x}px`;
  orb.dataset.side = useRight ? 'right' : 'left';
  orb.style.top = `${Math.max(4, Math.min(272, position.y + 68)) - position.y}px`;
  const name = document.querySelector<HTMLElement>('#pet-name')!;
  name.style.top = `${position.y + 121 <= 296 ? 100 : Math.max(4, position.y + 92 - 56 * scale - 29) - position.y}px`;
  if (snapPlacement) {
    // OS window coordinates and the body offset must settle in the same frame,
    // especially when a native Dock drag ends near a screen edge.
    void egg.getBoundingClientRect();
    egg.style.removeProperty('transition');
    document.querySelector<HTMLElement>('.shadow')!.style.removeProperty('transition');
    if (firstFrame) babyShell.style.removeProperty('transition');
  }
  if (babySaveFailed) { document.querySelector('#save-status')!.textContent = ''; babySaveFailed = false; }
  playEntrance();
}
let tuftSprout: ReturnType<typeof setTimeout> | undefined;
function sproutTuft() {
  clearTimeout(tuftSprout);
  egg.dataset.sprout = 'true';
  tuftSprout = setTimeout(() => { delete egg.dataset.sprout; }, 900);
}
function showBabyFailure() {
  babySaveFailed = true;
  document.querySelector('#save-status')!.textContent = '생활을 저장하지 못했어요. 잠시 후 다시 시도해요.';
}
const unsubscribeBaby = window.babyLife.subscribe(renderBaby);
const unsubscribeBabyFailure = window.babyLife.onSaveFailed(showBabyFailure);
void window.babyLife.read().then(renderBaby).catch(showBabyFailure);
window.addEventListener('unload', () => { unsubscribeBaby(); unsubscribeBabyFailure(); wakeMotion.dispose(); }, { once: true });
async function placeFood(x: number, y: number) {
  if (!babyState?.offerId || feeding) return;
  if (x < 0 || x > 420 || y < 0 || y > 300) {
    renderBaby(babyState); return;
  }
  feeding = true; food.disabled = true;
  try { renderBaby(await window.babyLife.feed(babyState.offerId, x, y)); }
  catch { showBabyFailure(); }
  finally { feeding = false; if (babyState) { food.disabled = Boolean(babyState.meal) || babyState.attention.holdLife; } }
}
food.addEventListener('pointerdown', event => {
  if (event.button !== 0 || foodPointer !== undefined || activePointer !== undefined || feeding) return;
  event.preventDefault(); foodPointer = event.pointerId; foodMoved = false;
  foodStart = { x: event.clientX, y: event.clientY };
  food.setPointerCapture(event.pointerId); window.petWindow.hover(true);
});
food.addEventListener('pointermove', event => {
  if (event.pointerId !== foodPointer) return;
  if (Math.hypot(event.clientX - foodStart.x, event.clientY - foodStart.y) > 5) foodMoved = true;
  food.style.left = `${Math.max(0, Math.min(376, event.clientX - 22))}px`;
  food.style.top = `${Math.max(0, Math.min(256, event.clientY - 22))}px`;
});
food.addEventListener('pointerup', event => {
  if (event.pointerId !== foodPointer) return;
  const moved = foodMoved;
  foodPointer = undefined; food.releasePointerCapture(event.pointerId);
  void placeFood(moved ? event.clientX : 220, moved ? event.clientY : 190);
  hovering = false; syncHover(event.clientX, event.clientY);
});
function cancelFood() {
  if (foodPointer === undefined) return;
  const pointer = foodPointer; foodPointer = undefined;
  if (food.hasPointerCapture(pointer)) food.releasePointerCapture(pointer);
  renderBaby(babyState); hovering = false; window.petWindow.hover(false);
}
food.addEventListener('pointercancel', cancelFood);
food.addEventListener('lostpointercapture', cancelFood);
window.addEventListener('blur', cancelFood);
food.addEventListener('click', event => { if (event.detail === 0) void placeFood(220, 190); });

const unsubscribeDirection = window.babyLife.onDirection(direction => { egg.dataset.direction = direction; });
const unsubscribeSnooze = window.babyLife.onSnooze(shape => {
  hovering = false;
  renderChildSnooze(shape);
});
window.addEventListener('unload', unsubscribeSnooze, { once: true });
window.addEventListener('unload', unsubscribeDirection, { once: true });
// The child glances up for a suggestion or snooze. Alternate the animation name to restart an active glint.
let proposalGesture: ReturnType<typeof setTimeout> | undefined;
const unsubscribeProposal = window.babyLife.onProposal(() => {
  clearTimeout(proposalGesture);
  egg.toggleAttribute('data-glint-repeat');
  egg.dataset.proposal = 'true';
  proposalGesture = setTimeout(() => { delete egg.dataset.proposal; }, 1600);
});
window.addEventListener('unload', unsubscribeProposal, { once: true });
const unsubscribeMorning = window.babyLife.onMorning(token => {
  if (token === null) delete egg.dataset.morning;
  else egg.dataset.morning = String(token);
  updateBabyLabel();
  if (token === null) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!document.hidden && egg.dataset.morning === String(token) && egg.dataset.growth !== 'baby') {
      window.babyLife.morningPainted(token);
    }
  }));
});
window.addEventListener('unload', unsubscribeMorning, { once: true });

function clearWifiNotice() {
  if (wifiFollowFrame !== undefined) cancelAnimationFrame(wifiFollowFrame);
  wifiFollowFrame = undefined;
  wifiNotice.textContent = '';
  delete egg.dataset.wifiNotice;
}
function followWifiNotice() {
  // Read the painted body so CSS transitions and cursor-following motion are included.
  const body = babyShell.getBoundingClientRect();
  const width = wifiNotice.offsetWidth;
  const height = wifiNotice.offsetHeight;
  const center = body.left + body.width / 2;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, center - width / 2));
  const above = body.top >= height + 23;
  const desiredTop = above ? body.top - height - 15 : body.bottom + 12;
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, desiredTop));
  wifiNotice.toggleAttribute('data-below', !above);
  wifiNotice.style.left = `${left}px`;
  wifiNotice.style.top = `${top}px`;
  wifiNotice.style.setProperty('--wifi-tail', `${Math.max(8, Math.min(width - 8, center - left))}px`);
  wifiFollowFrame = requestAnimationFrame(followWifiNotice);
}
const unsubscribeWifi = window.babyLife.onWifiNotice(visible => {
  if (!visible || document.hidden || !babyState || babyState.quiet) {
    clearWifiNotice();
    return;
  }
  wifiNotice.textContent = '와이파이 연결이 끊겼어요';
  egg.dataset.wifiNotice = 'true';
  if (wifiFollowFrame === undefined) followWifiNotice();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) clearWifiNotice(); });
window.addEventListener('unload', () => { clearWifiNotice(); unsubscribeWifi(); }, { once: true });

// D-089 (2): the growth omen, the invite and first cards, and the witnessed scene. The main process saves each scene
// and decides what comes next; this page only plays it and stops whenever a save is refused (hidden, locked, failed).
const growthCard = document.querySelector<HTMLElement>('#growth-card')!;
const growthYes = document.querySelector<HTMLButtonElement>('#growth-yes')!;
const growthNo = document.querySelector<HTMLButtonElement>('#growth-no')!;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let omenTimer: ReturnType<typeof setTimeout> | undefined;
const unsubscribeOmen = window.growthScene.onOmen(() => {
  clearTimeout(omenTimer); egg.dataset.omen = 'true';
  omenTimer = setTimeout(() => { delete egg.dataset.omen; }, 2400);
});
// Above the head (tuft included) when it fits, else below the body, name tag and orb; for these card sizes in the
// 420×300 stage one of the two always fits. Called on every move so a dragged pet keeps its card beside it.
function placeGrowthCard() {
  const card = document.querySelector<HTMLElement>('#growth-card');
  if (!card || card.hidden) return;
  const box = (selector: string) => egg.querySelector(selector)!.getBoundingClientRect();
  const body = box('.shell');
  const bottom = Math.max(body.bottom, ...['#pet-name', '#emotion-orb']
    .filter(selector => card.dataset.card !== 'preparation' || Number(getComputedStyle(egg.querySelector(selector)!).opacity) > 0)
    .map(box).filter(r => r.height > 0).map(r => r.bottom));
  const left = Math.max(4, Math.min(innerWidth - card.offsetWidth - 4, body.left + body.width / 2 - card.offsetWidth / 2));
  const grownTuftTop = egg.dataset.growth === 'adult'
    ? Math.min(box('.tuft').top, box('.adult-tuft').top) - 2 : body.top;
  const above = Math.min(body.top - 12, grownTuftTop - 6) - card.offsetHeight;
  const below = bottom + 8;
  const top = above >= 4 ? above : below + card.offsetHeight <= innerHeight - 4 ? below
    : body.top > innerHeight - bottom ? 4 : innerHeight - card.offsetHeight - 4;
  card.style.left = `${left}px`; card.style.top = `${top}px`;
}
let shownIntroduction: number | undefined;
let growthActionToken: number | undefined;
let answeringGrowth = false;
let growthFeedback: ReturnType<typeof setTimeout> | undefined;
const growthStatus = document.querySelector<HTMLElement>('#growth-status')!;
const grownCardText: Record<Exclude<PetGrowthCard, 'preparation'>, [string, string, string]> = {
  invite: ['자라려는 것 같아요.', '지금 함께 볼게요', '나중에'],
  intro: ['이제 빠진 시각을 제안하고, 부탁한 내용을 기억할 수 있어요.', '어린이 안내 시작', '나중에'],
  'adult-invite': ['성체가 될 준비가 됐어요. 함께 자랄까요?', '함께 자라기', '나중에'],
  'adult-confirm': ['성체가 될 준비가 됐어요. 함께 자랄까요?', '함께 자라기', '나중에'],
  'adult-grown': ['성체가 됐어요. 내일 일정에 연결한 준비 할 일을 오늘로 옮길지 물어볼 수 있어요.', '확인', ''],
};
function showGrowthCard(card: PetGrowthCard | null, token?: number, offer?: PetGrowthCardData) {
  shownIntroduction = card === 'intro' ? token : undefined;
  growthActionToken = card !== 'intro' ? token : undefined;
  const aiNotice = document.querySelector<HTMLElement>('#growth-ai-notice')!;
  aiNotice.hidden = shownIntroduction === undefined;
  const preparation = document.querySelector<HTMLElement>('#growth-preparation')!;
  preparation.hidden = card !== 'preparation' || !offer;
  document.querySelector<HTMLElement>('#growth-preparation-date')!.hidden = preparation.hidden;
  growthCard.hidden = card === null; growthCard.dataset.card = card ?? '';
  egg.dataset.growthCard = card ?? '';
  if (!card) { hovering = false; window.petWindow.hover(false); return; }
  clearTimeout(growthFeedback); growthStatus.textContent = '';
  let copy: [string, string, string];
  if (card === 'preparation' && offer) {
    copy = ['내일 일정의 준비 할 일을 오늘로 옮길까요?', '오늘로 옮기기', '그대로 두기'];
    for (const [id, value] of [['schedule', offer.scheduleTitle], ['task', offer.taskTitle],
      ['date', `${offer.from} → ${offer.to}`]]) {
      const detail = document.querySelector<HTMLElement>(`#growth-preparation-${id}`)!;
      detail.textContent = value; detail.title = value;
    }
  } else if (card === 'preparation') return;
  else copy = grownCardText[card];
  document.querySelector('#growth-card-text')!.textContent = copy[0];
  growthYes.textContent = copy[1];
  growthNo.textContent = copy[2]; growthNo.hidden = !copy[2];
  placeGrowthCard();
  if (growthActionToken !== undefined) (growthNo.hidden ? growthYes : growthNo).focus({ preventScroll: true });
  if (shownIntroduction !== undefined) requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token !== undefined && shownIntroduction === token && !document.hidden && !growthCard.hidden && !aiNotice.hidden && aiNotice.getClientRects().length)
      void window.growthScene.introViewed(token).catch(() => {});
  }));
}
function showGrowthFeedback(message: string) {
  clearTimeout(growthFeedback);
  growthStatus.textContent = message;
  growthFeedback = setTimeout(() => { growthStatus.textContent = ''; }, 5500);
}
const answerGrowth = async (yes: boolean) => {
  if (answeringGrowth) return;
  answeringGrowth = true;
  const preparation = growthCard.dataset.card === 'preparation';
  try {
    const result = await window.growthScene.answer(yes, growthActionToken);
    if (result.message) showGrowthFeedback(result.message);
  } catch {
    showGrowthFeedback(preparation ? '응답을 저장하지 못했어요. 다시 시도해 주세요.' : '성장을 저장하지 못했어요. 다시 시도해 주세요.');
  } finally { answeringGrowth = false; }
};
growthYes.addEventListener('click', () => void answerGrowth(true));
growthNo.addEventListener('click', () => void answerGrowth(false));
growthCard.addEventListener('keydown', event => {
  if (event.key === 'Escape' && growthActionToken !== undefined && growthCard.dataset.card !== 'preparation') void answerGrowth(false);
});
const unsubscribeGrowthCard = window.growthScene.onCard(showGrowthCard);
let growthPlacementFrame = 0;
const repositionDuringMovement = () => {
  if (growthCard.hidden || growthActionToken === undefined) return;
  placeGrowthCard();
  growthPlacementFrame = requestAnimationFrame(repositionDuringMovement);
};
const petIsMoving = (event: TransitionEvent) => event.target === egg && event.propertyName === 'transform';
egg.addEventListener('transitionrun', event => {
  if (petIsMoving(event)) { cancelAnimationFrame(growthPlacementFrame); repositionDuringMovement(); }
});
const finishGrowthPlacement = (event: TransitionEvent) => {
  if (!petIsMoving(event)) return;
  cancelAnimationFrame(growthPlacementFrame);
  placeGrowthCard();
};
egg.addEventListener('transitionend', finishGrowthPlacement);
egg.addEventListener('transitioncancel', finishGrowthPlacement);
// [scene, ms before its save, ms after]: about seven seconds, the glow 0.8 s (D-089). 「빛이 걷힘」 saves the child
// midway so the tuft sprouts then.
const growthSteps = [['curl', 1800, 0], ['glow', 800, 0], ['settled', 500, 900], ['met', 2800, 0]] as const;
let growthRun = 0;
async function playGrowth(next: string | null, run: number) {
  // A sleeping baby wakes first (the main process holds life awake during the scene) and the wake gesture plays; a meal
  // already under way (opened from the menu) is finished first. Bounded, so the scene never waits for good.
  const settling = () => egg.dataset.waking === 'true' || ['sleeping', 'approaching', 'eating'].includes(egg.dataset.life ?? '');
  for (let i = 0; i < 600 && run === growthRun && settling(); i++) await wait(50);
  for (let index = growthSteps.findIndex(([scene]) => scene === next); index >= 0 && index < growthSteps.length; index++) {
    const [scene, before, after] = growthSteps[index];
    if (run !== growthRun) return;
    egg.dataset.growthScene = scene;
    await wait(before);
    if (run !== growthRun) return;
    try { await window.growthScene.witness(scene); } catch { if (run === growthRun) delete egg.dataset.growthScene; return; }
    await wait(after);
  }
  if (run === growthRun) delete egg.dataset.growthScene;
}
const unsubscribeGrowthPlay = window.growthScene.onPlay(next => { void playGrowth(next, ++growthRun); });
const unsubscribeGrowthPause = window.growthScene.onPause(() => { growthRun++; delete egg.dataset.growthScene; });
window.addEventListener('unload', () => { clearTimeout(growthFeedback); cancelAnimationFrame(growthPlacementFrame); unsubscribeOmen(); unsubscribeGrowthCard(); unsubscribeGrowthPlay(); unsubscribeGrowthPause(); }, { once: true });
}
