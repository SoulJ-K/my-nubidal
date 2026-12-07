import { contextBridge, ipcRenderer } from 'electron';
import type { EggSnapshot } from '../shared/pet-state';

// Only a read-only pet snapshot and gestures; no filesystem, SQL, shell, or general IPC.
contextBridge.exposeInMainWorld('petWindow', {
  onEntrance: (listener: (show: boolean) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, show: boolean) => listener(show === true);
    ipcRenderer.on('pet:entrance', receive);
    return () => ipcRenderer.removeListener('pet:entrance', receive);
  },
  onNativeDragReset: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('pet:native-drag-reset', receive);
    return () => ipcRenderer.removeListener('pet:native-drag-reset', receive);
  },
  snapshot: () => ipcRenderer.invoke('egg:snapshot'),
  hover: (interactive: boolean) => ipcRenderer.send('egg:hover', interactive),
  beginDrag: () => ipcRenderer.send('egg:drag-start'),
  onStrokeReady: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('egg:stroke-ready', receive);
    return () => ipcRenderer.removeListener('egg:stroke-ready', receive);
  },
  onSaveFailed: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('egg:save-failed', receive);
    return () => ipcRenderer.removeListener('egg:save-failed', receive);
  },
  moveDrag: () => ipcRenderer.send('egg:drag-move'),
  endDrag: () => ipcRenderer.invoke('egg:drag-end'),
  cancelDrag: () => ipcRenderer.send('egg:drag-cancel'),
});

contextBridge.exposeInMainWorld('petBrain', {
  read: () => ipcRenderer.invoke('pet:read-state'),
  subscribe: (listener: (state: EggSnapshot) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, state: EggSnapshot) => listener(state);
    ipcRenderer.on('pet:state', receive);
    return () => ipcRenderer.removeListener('pet:state', receive);
  },
});

contextBridge.exposeInMainWorld('babyLife', {
  setReducedMotion: (enabled: boolean) => ipcRenderer.send('baby:reduced-motion', enabled),
  read: () => ipcRenderer.invoke('baby:read'),
  onDirection: (listener: (direction: 'left' | 'right') => void) => {
    const receive = (_event: Electron.IpcRendererEvent, direction: 'left' | 'right') => listener(direction);
    ipcRenderer.on('baby:direction', receive);
    return () => ipcRenderer.removeListener('baby:direction', receive);
  },
  onSnooze: (listener: (shape: ChildSnoozeShape | null) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, shape: ChildSnoozeShape | null) => listener(shape);
    ipcRenderer.on('baby:snooze', receive);
    return () => ipcRenderer.removeListener('baby:snooze', receive);
  },
  onProposal: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('baby:proposal', receive);
    return () => ipcRenderer.removeListener('baby:proposal', receive);
  },
  onMorning: (listener: (token: number | null) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, token: number | null) => listener(token);
    ipcRenderer.on('baby:morning', receive);
    return () => ipcRenderer.removeListener('baby:morning', receive);
  },
  onWifiNotice: (listener: (visible: boolean) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, visible: boolean) => listener(visible === true);
    ipcRenderer.on('baby:wifi-notice', receive);
    return () => ipcRenderer.removeListener('baby:wifi-notice', receive);
  },
  morningPainted: (token: number) => ipcRenderer.send('baby:morning-painted', token),
  feed: (offerId: string, x: number, y: number) => ipcRenderer.invoke('baby:feed', offerId, x, y),
  subscribe: (listener: (state: import('../pet/baby-life').BabyPresentation) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, state: import('../pet/baby-life').BabyPresentation) => listener(state);
    ipcRenderer.on('baby:state', receive);
    return () => ipcRenderer.removeListener('baby:state', receive);
  },
  onSaveFailed: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('baby:save-failed', receive);
    return () => ipcRenderer.removeListener('baby:save-failed', receive);
  },
});

// D-089 (2): the witnessed growth scene. The page only plays scenes and asks to save them; the main process decides.
contextBridge.exposeInMainWorld('growthScene', {
  read: () => ipcRenderer.invoke('growth:read'),
  witness: (scene: string) => ipcRenderer.invoke('growth:witness', scene),
  answer: (yes: boolean, token?: number) => token === undefined
    ? ipcRenderer.invoke('growth:answer', yes) : ipcRenderer.invoke('growth:answer', yes, token),
  introViewed: (token: number) => ipcRenderer.invoke('growth:intro-viewed', token),
  onPlay: (listener: (next: string | null) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, next: string | null) => listener(next);
    ipcRenderer.on('growth:play', receive); return () => ipcRenderer.removeListener('growth:play', receive);
  },
  onPause: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('growth:pause', receive); return () => ipcRenderer.removeListener('growth:pause', receive);
  },
  onCard: (listener: (card: PetGrowthCard | null, token?: number, offer?: PetGrowthCardData) => void) => {
    const receive = (_event: Electron.IpcRendererEvent, card: PetGrowthCard | null, token?: number, offer?: PetGrowthCardData) => listener(card, token, offer);
    ipcRenderer.on('growth:card', receive); return () => ipcRenderer.removeListener('growth:card', receive);
  },
  onOmen: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('growth:omen', receive); return () => ipcRenderer.removeListener('growth:omen', receive);
  },
});

// The witnessed sequence uses this same pet window, never a second renderer.
contextBridge.exposeInMainWorld('hatch', {
  read: () => ipcRenderer.invoke('hatch:read'),
  witness: (revision: number, epoch: number, scene: import('../pet/lifecycle').HatchScene) =>
    ipcRenderer.invoke('hatch:witness', revision, epoch, scene),
  name: (revision: number, epoch: number, name: string) =>
    ipcRenderer.invoke('hatch:name', revision, epoch, name),
  subscribe: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on('hatch:changed', receive);
    return () => ipcRenderer.removeListener('hatch:changed', receive);
  },
});
