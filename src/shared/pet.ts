/** Identity and current growth view (legacy EggSnapshot name). Egg life and actual care events are persisted separately. */
export interface EggSnapshot {
  readonly petId: string;
  readonly createdAt: string;
  readonly birthColor?: import('../pet/lifecycle').BirthColor;
  readonly stage: 'egg' | 'baby';
}
