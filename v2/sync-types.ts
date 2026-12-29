export type Review = { rate: number; comment: string; private: boolean };
export type Collection = Review & { type: number };
export type Change =
  | { kind: "collection"; id: number; value: Collection }
  | { kind: "episode"; id: number; value: { type: 0 | 2 } };
export type Pending = {
  showId: number;
  change: Change;
  revision: number;
  error?: string;
};
export type Snapshot = {
  collection: Collection;
  episodes: Record<number, boolean>;
};
export type SyncState = {
  pending?: Record<string, Pending>;
  mirror?: Record<number, Snapshot>;
};
