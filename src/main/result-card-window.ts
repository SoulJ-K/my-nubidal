import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { BABY_DRAG_ENDED, babyScreenBounds } from './windows';

/** Non-activating automatic presentation; buttons activate only on deliberate input. */
export async function createResultCardWindow(pet: BrowserWindow) {
  const page = path.join(__dirname, '../renderer/result-card.html');
  const win = new BrowserWindow({ width: 280, height: 160, show: false, frame: false,
    transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true,
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: { preload: path.join(__dirname, '../preload/prompt.js'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false } });
  // The card shows a schedule title: keep it out of screen sharing and recording (D-093). The pet body stays visible.
  win.setContentProtection(true);
  let lastTail = '';
  // Hold the opening body position for this visible session. The baby may move,
  // but a button the user is aiming for must not move with it.
  let openingBody: Electron.Rectangle | null = null;
  const captureBody = () => {
    const bounds=pet.getBounds();
    return babyScreenBounds(pet) ?? {x:bounds.x+36,y:bounds.y+152,width:104,height:92};
  };
  const place = () => {
    if (pet.isDestroyed() || win.isDestroyed()) return;
    const body = openingBody; if (!body) return;
    const area = screen.getDisplayMatching(body).workArea;
    const size = win.getBounds();
    const x = Math.max(area.x, Math.min(area.x + area.width - size.width, body.x + body.width / 2 - size.width / 2));
    const above = body.y - size.height - 8;
    let finalX = x, finalY = above, placement = 'above';
    if (above < area.y) {
      // At the top edge there is no room above. Prefer beside the baby so the
      // card still leaves the body and its name/orb visible.
      const right = body.x + body.width + 12, left = body.x - size.width - 12;
      if (right + size.width <= area.x + area.width) { finalX = right; finalY = body.y; placement = 'right'; }
      else if (left >= area.x) { finalX = left; finalY = body.y; placement = 'left'; }
      else { finalY = body.y + body.height + 12; placement = 'below'; }
    }
    finalY = Math.max(area.y, Math.min(area.y + area.height - size.height, finalY));
    win.setPosition(Math.round(finalX), Math.round(finalY));
    const tail = JSON.stringify({placement,
      x:Math.round(Math.max(22,Math.min(size.width-42,body.x+body.width/2-finalX-10))),
      y:Math.round(Math.max(22,Math.min(size.height-50,body.y+body.height/2-finalY-10)))});
    if (tail !== lastTail && !win.webContents.isDestroyed()) {
      lastTail = tail;
      void win.webContents.executeJavaScript(`(() => { const p=${tail}; document.body.dataset.placement=p.placement;
        document.body.style.setProperty('--tail-x',p.x+'px'); document.body.style.setProperty('--tail-y',p.y+'px'); })()`).catch(()=>{lastTail='';});
    }
  };
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w, _p, reply) => reply(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  await win.loadFile(page);
  let disposed = false, measuring = false;
  const measure = () => {
    if(measuring || win.isDestroyed() || pet.isDestroyed() || win.webContents.isDestroyed()) return;
    measuring=true;
    void win.webContents.executeJavaScript('Math.ceil(document.querySelector("main").getBoundingClientRect().height + 28)').then(height=>{
      if(win.isDestroyed() || pet.isDestroyed() || !Number.isFinite(height))return;
      const area=screen.getDisplayMatching(openingBody ?? pet.getBounds()).workArea;
      const size=Math.max(100,Math.min(area.height,height));
      if(win.getBounds().height!==size) win.setSize(280,size);
      place();
    }).catch(()=>{}).finally(()=>{measuring=false;});
  };
  // After the user drags the baby elsewhere, follow once. If the pointer moved onto the
  // card after the drop (a button may be its target), wait until it leaves the card; a
  // drop that itself lands on the card is not aiming at it. Autonomous moves stay held,
  // unless the baby ends up hidden under the card (see coveredTicks).
  let followTimer: NodeJS.Timeout | undefined;
  let followWhenPointerLeaves = false;
  let coveredTicks = 0;
  const pointerOnCard = (cursor = screen.getCursorScreenPoint()) => {
    const card = win.getBounds();
    return cursor.x >= card.x && cursor.x < card.x + card.width && cursor.y >= card.y && cursor.y < card.y + card.height;
  };
  // A quarter or more of the body under the visible card (inside the 10px side/top and 18px bottom margins).
  const coversBody = () => {
    const card = win.getBounds(), body = captureBody();
    const w = Math.min(card.x + card.width - 10, body.x + body.width) - Math.max(card.x + 10, body.x);
    const h = Math.min(card.y + card.height - 18, body.y + body.height) - Math.max(card.y + 10, body.y);
    return w > 0 && h > 0 && w * h * 4 >= body.width * body.height;
  };
  const followNow = () => { followWhenPointerLeaves = false; coveredTicks = 0; openingBody = captureBody(); place(); };
  const follow = () => {
    clearTimeout(followTimer); followWhenPointerLeaves = false;
    const dropped = screen.getCursorScreenPoint();
    followTimer = setTimeout(() => {
      if (win.isDestroyed() || pet.isDestroyed() || !win.isVisible() || !openingBody) return;
      const cursor = screen.getCursorScreenPoint();
      if (pointerOnCard(cursor) && Math.hypot(cursor.x - dropped.x, cursor.y - dropped.y) > 6) { followWhenPointerLeaves = true; return; }
      followNow();
    }, 300);
  };
  (pet as NodeJS.EventEmitter).on(BABY_DRAG_ENDED, follow);
  // The existing sizing tick also lets a held card follow once the pointer has left it, and
  // moves it off a baby that has stayed under it for 0.5s (5 ticks) while the pointer is elsewhere.
  // A baby only passing under it, or a pointer aiming at a button, leaves it in place.
  const sizingTimer=setInterval(()=>{if(!win.isDestroyed() && !pet.isDestroyed() && win.isVisible()){
    if(followWhenPointerLeaves && openingBody && !pointerOnCard()) followNow();
    else if(openingBody && coversBody() && !pointerOnCard()) { if(++coveredTicks >= 5) followNow(); }
    else coveredTicks = 0;
    measure();
  }},100);
  const cleanup = () => {
    clearInterval(sizingTimer); clearTimeout(followTimer);
    (pet as NodeJS.EventEmitter).removeListener(BABY_DRAG_ENDED, follow);
    openingBody = null;
  };
  // OS shutdown / forced window destruction can bypass the close/dispose path.
  win.once('closed', cleanup);
  pet.once('closed', cleanup);
  win.on('close', event => { if (!disposed) { event.preventDefault(); win.hide(); openingBody = null; followWhenPointerLeaves = false; coveredTicks = 0; } });
  return { win, page,
    refresh(visible: boolean) {
      if (win.isDestroyed() || pet.isDestroyed()) return;
      win.webContents.send('assistant:changed');
      if (visible && pet.isVisible()) {
        if (!win.isVisible() || !openingBody) openingBody = captureBody();
        measure(); place(); if (!win.isVisible()) win.showInactive();
      } else { win.hide(); openingBody = null; followWhenPointerLeaves = false; coveredTicks = 0; }
    },
    dispose() { disposed = true; cleanup(); pet.removeListener('closed', cleanup); if (!win.isDestroyed()) win.destroy(); },
  };
}
