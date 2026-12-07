type PetGrowthCard = 'invite' | 'intro' | 'adult-invite' | 'adult-confirm' | 'adult-grown' | 'preparation';
type PetGrowthCardData = import('./task').PreparationOffer;
type ChildSnoozeShape = { scale: number; left: number; top: number };

interface Window {
  babyLife: {
    setReducedMotion: (enabled: boolean) => void;
    onDirection: (listener: (direction: 'left' | 'right') => void) => () => void;
    onSnooze: (listener: (shape: ChildSnoozeShape | null) => void) => () => void;
    /** The child looks up at a suggestion card once (D-089). */
    onMorning: (listener: (token: number | null) => void) => () => void;
    morningPainted: (token: number) => void;
    onWifiNotice: (listener: (visible: boolean) => void) => () => void;
    onProposal: (listener: () => void) => () => void;
    read: () => Promise<import('../pet/baby-life').BabyPresentation | null>;
    feed: (offerId: string, x: number, y: number) => Promise<import('../pet/baby-life').BabyPresentation>;
    subscribe: (listener: (state: import('../pet/baby-life').BabyPresentation) => void) => () => void;
    onSaveFailed: (listener: () => void) => () => void;
  };
  growthScene: {
    read: () => Promise<{ playing: boolean; card: PetGrowthCard | null; next: import('../pet/growth').GrowthScene | null }>;
    witness: (scene: import('../pet/growth').GrowthScene) => Promise<unknown>;
    answer: (yes: boolean, token?: number) => Promise<{ message?: string }>;
    introViewed: (token: number) => Promise<boolean>;
    onPlay: (listener: (next: import('../pet/growth').GrowthScene | null) => void) => () => void;
    onPause: (listener: () => void) => () => void;
    onCard: (listener: (card: PetGrowthCard | null, token?: number, offer?: PetGrowthCardData) => void) => () => void;
    onOmen: (listener: () => void) => () => void;
  };
  petBrain: {
    read: () => Promise<import('./pet-state').EggSnapshot>;
    subscribe: (listener: (state: import('./pet-state').EggSnapshot) => void) => () => void;
  };
  petWindow: {
    onEntrance: (listener: (show: boolean) => void) => () => void;
    onNativeDragReset: (listener: () => void) => () => void;
    snapshot: () => Promise<import('./pet').EggSnapshot & { name?: string | null }>;
    hover: (interactive: boolean) => void;
    beginDrag: () => void;
    onStrokeReady: (listener: () => void) => () => void;
    onSaveFailed: (listener: () => void) => () => void;
    moveDrag: () => void;
    endDrag: () => Promise<boolean>;
    cancelDrag: () => void;
  };
}
