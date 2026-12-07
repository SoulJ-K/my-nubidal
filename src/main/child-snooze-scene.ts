import { BrowserWindow, screen, type Rectangle } from 'electron';
import { babyBodyInset } from '../pet/baby-life';

interface SnoozeCue {
  count: 1 | 2;
  active(): boolean;
}

const edge = 8;
const body = babyBodyInset();
const sizes = { 1: 5.5, 2: 3 } as const;
const duration = { 1: 5000, 2: 60_000 } as const;
const crossingMs = 750;

function geometry(count: SnoozeCue['count']) {
  const scale = sizes[count];
  return { scale, left: edge, top: Math.ceil(14 * scale) + edge,
    width: body.width * scale, height: body.height * scale };
}

interface Scene {
  cue: SnoozeCue;
  area: Rectangle;
  original: Rectangle;
  windows: BrowserWindow[];
  reduced: boolean;
  started?: number;
  timeout?: NodeJS.Timeout;
  hop?: { index: number; from: number; to: number };
  direction: number;
  swap: number;
  crossingAt?: number;
}

/** Transient presentation. Only the original pet window can receive pet commands or save its position. */
export class ChildSnoozeScene {
  private scene?: Scene;
  private pending: SnoozeCue[] = [];

  constructor(private pet: BrowserWindow, private page: string, private eligible: () => boolean,
    private ignoreMouse: () => void, private failed: () => void) {}

  get running(): boolean { return this.scene?.started !== undefined; }

  enqueue(cue: SnoozeCue): void {
    if (this.eligible()) this.pending.push(cue);
  }

  cancel(): void {
    this.pending = [];
    this.finish();
  }

  check(): void {
    if (!this.scene && !this.pending.length) return;
    if (!this.eligible()) this.cancel();
    else if (this.scene && !this.scene.cue.active()) this.finish();
  }

  step(anchor: () => Rectangle, preference: 'bottom' | 'cursor', reduced: boolean, dt: number): void {
    if (this.scene || this.pending.length) {
      if (!this.eligible()) { this.cancel(); return; }
      // If the system switches to reduced motion mid-scene, return to the original pet.
      if (reduced && this.scene && !this.scene.reduced) this.finish();
    }
    if (!this.scene && this.pending.length) {
      const cue = this.pending.shift()!;
      if (cue.active()) void this.start(cue, anchor(), reduced);
    }
    const scene = this.scene;
    if (!scene || scene.started === undefined || scene.reduced) return;
    const now = performance.now();
    if (scene.cue.count === 2) {
      if (scene.crossingAt !== undefined) {
        const phase = Math.min(1, (now - scene.crossingAt) / crossingMs);
        this.placeCorners(scene, phase);
        if (phase === 1) scene.crossingAt = undefined;
      }
      return;
    }
    if (now - scene.started >= duration[1]) { this.finish(); return; }
    const { width, height } = geometry(1);
    const { area } = scene;
    const current = this.pet.getBounds();
    let x: number, y: number;
    if (preference === 'bottom') {
      const hop = Math.floor((now - scene.started) / 1000);
      const floor = area.y + area.height - current.height;
      if (scene.hop?.index !== hop) {
        const right = area.x + area.width - current.width;
        if (current.x >= right - 12) scene.direction = -1;
        else if (current.x <= area.x + 12) scene.direction = 1;
        scene.hop = { index: hop, from: current.x,
          to: Math.max(area.x, Math.min(right, current.x + scene.direction * 145)) };
      }
      const phase = Math.min(1, ((now - scene.started) % 1000) / 700);
      const travel = phase * phase * (3 - 2 * phase);
      x = scene.hop.from + (scene.hop.to - scene.hop.from) * travel;
      y = floor - 32 * Math.sin(Math.PI * phase);
    } else {
      const cursor = screen.getCursorScreenPoint();
      const targetX = cursor.x + width + 34 <= area.x + area.width ? cursor.x + 26 : cursor.x - width - 26;
      const targetY = cursor.y + height + 42 <= area.y + area.height ? cursor.y + 34 : cursor.y - height - 34;
      const deltaX = targetX - current.x, deltaY = targetY - current.y;
      const fraction = Math.min(1, dt * .65 / Math.max(1, Math.hypot(deltaX, deltaY)));
      x = current.x + deltaX * fraction;
      y = current.y + deltaY * fraction;
    }
    const bounds = this.clamp(scene, x, y);
    if (bounds.x !== current.x || bounds.y !== current.y) this.pet.setPosition(bounds.x, bounds.y);
  }

  private clamp(scene: Scene, x: number, y: number): Rectangle {
    const { area } = scene;
    const shape = geometry(scene.cue.count);
    const width = shape.width + 2 * edge, height = shape.height + shape.top + edge;
    return { width, height, x: Math.round(Math.max(area.x, Math.min(area.x + area.width - width, x))),
      y: Math.round(Math.max(area.y, Math.min(area.y + area.height - height, y))) };
  }

  private async start(cue: SnoozeCue, anchor: Rectangle, reduced: boolean): Promise<void> {
    const scene: Scene = { cue, area: screen.getDisplayMatching(anchor).workArea, original: this.pet.getBounds(),
      windows: [this.pet], reduced, direction: 1, swap: 0 };
    const { width, height } = this.clamp(scene, anchor.x, anchor.y);
    if (scene.area.width < width * cue.count || scene.area.height < height * cue.count) return;
    this.scene = scene;
    try {
      const shape = geometry(cue.count);
      if (cue.count === 2) {
        const query = { scale: String(shape.scale), left: String(shape.left), top: String(shape.top) };
        const loads: Promise<void>[] = [];
        for (let index = 1; index < 4; index++) {
          const copy = new BrowserWindow({
            width, height, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
            hasShadow: false, resizable: false, movable: false, focusable: false, alwaysOnTop: true, skipTaskbar: true,
            ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
          });
          scene.windows.push(copy);
          copy.setIgnoreMouseEvents(true);
          copy.webContents.on('will-navigate', event => event.preventDefault());
          copy.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
          const lost = () => { if (this.scene === scene) this.finish(); };
          copy.once('closed', lost);
          copy.webContents.once('render-process-gone', lost);
          loads.push(copy.loadFile(this.page, { query, hash: 'child-snooze-copy' }));
        }
        await Promise.all(loads);
      }
      if (this.scene !== scene) return;
      if (!this.eligible() || !cue.active()) { this.finish(); return; }
      scene.original = this.pet.getBounds();
      this.ignoreMouse();
      if (this.scene !== scene) return;
      scene.started = performance.now();
      this.pet.webContents.send('baby:snooze', shape);
      if (cue.count === 2) {
        this.placeCorners(scene);
        for (const copy of scene.windows.slice(1)) copy.showInactive();
      } else {
        this.pet.setBounds(this.clamp(scene, anchor.x + (anchor.width - width) / 2,
          anchor.y + anchor.height - height));
      }
      this.schedule(scene);
    } catch {
      if (this.scene !== scene) return;
      this.finish();
      this.failed();
    }
  }

  private corner(scene: Scene, index: number, swap: number): Rectangle {
    const { area } = scene;
    const leftRight = Math.ceil(swap / 2) % 2;
    const topBottom = Math.floor(swap / 2) % 2;
    const x = index % 2 === leftRight ? area.x : area.x + area.width;
    const y = Math.floor(index / 2) === topBottom ? area.y : area.y + area.height;
    return this.clamp(scene, x, y);
  }

  private placeCorners(scene: Scene, phase = 1): void {
    const travel = phase * phase * (3 - 2 * phase);
    const bend = Math.sin(Math.PI * phase);
    scene.windows.forEach((win, index) => {
      const to = this.corner(scene, index, scene.swap);
      if (phase === 1) { win.setBounds(to); return; }
      const from = this.corner(scene, index, scene.swap - 1);
      let x = from.x + (to.x - from.x) * travel;
      let y = from.y + (to.y - from.y) * travel;
      // Give one pet in each pair the inside lane, leaving the other on the edge.
      // Limit the bend to half the available space so the two lanes never leave the display.
      if (to.x > from.x) y += (from.y === scene.area.y ? 1 : -1) * bend *
        Math.min(from.height, (scene.area.height - from.height) / 2);
      if (to.y > from.y) x += (from.x === scene.area.x ? 1 : -1) * bend *
        Math.min(from.width, (scene.area.width - from.width) / 2);
      const bounds = this.clamp(scene, x, y);
      win.setPosition(bounds.x, bounds.y);
    });
  }

  private schedule(scene: Scene): void {
    const swapping = scene.cue.count === 2 && !scene.reduced && scene.swap < 5;
    const at = scene.started! + (swapping ? (scene.swap + 1) * 10_000 : duration[scene.cue.count]);
    scene.timeout = setTimeout(() => {
      if (this.scene !== scene) return;
      if (!this.eligible() || !swapping || performance.now() >= scene.started! + duration[scene.cue.count]) {
        this.finish();
        return;
      }
      scene.swap++;
      scene.crossingAt = performance.now();
      this.schedule(scene);
    }, Math.max(0, Math.ceil(at - performance.now())));
  }

  private finish(): void {
    const scene = this.scene;
    if (!scene) return;
    this.scene = undefined;
    clearTimeout(scene.timeout);
    for (const copy of scene.windows.slice(1)) if (!copy.isDestroyed()) copy.destroy();
    if (scene.started === undefined || this.pet.isDestroyed()) return;
    this.pet.setBounds(scene.original);
    if (!this.pet.webContents.isDestroyed() && !this.pet.webContents.isCrashed())
      this.pet.webContents.send('baby:snooze', null);
  }
}
