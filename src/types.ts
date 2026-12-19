export type DimensionKey = 'passing' | 'hitting' | 'serving' | 'blocking' | 'setting';

/** Internal keys preserve backwards compatibility; displayed as Good, Okay, Bad. */
export type TierKey = 'elite' | 'solid' | 'developing';

export interface Player {
  id: string;
  name: string;
  createdAt: number;
}

export type TierBuckets = Record<TierKey, string[]>;

export type RankingsMap = Record<DimensionKey, TierBuckets>;

export interface HistoryEntry {
  id: string;
  timestamp: number;
  text: string;
  dim: DimensionKey | 'overall';
  playerId: string;
}

export interface VeliState {
  players: Record<string, Player>;
  rankings: RankingsMap;
  history: HistoryEntry[];
}

export interface DimensionStat {
  rank: number;
  total: number;
  tier: TierKey;
  tierIndex: number;
  tierSize: number;
  score: number;
}

export interface PlayerOverallItem {
  player: Player;
  dims: Record<DimensionKey, DimensionStat | null>;
  rankedCount: number;
  overallScore: number | null;
  overallTier: TierKey | null;
  overallRank: number | null;
}

export interface AllStats {
  byDim: Record<DimensionKey, Record<string, DimensionStat>>;
  overallList: PlayerOverallItem[];
  overallMap: Record<string, PlayerOverallItem>;
}

export interface GoogleConfig {
  clientId: string;
  apiKey: string;
  authWorkerUrl: string;
  fromEnv: boolean;
}

export interface StoredAuthSession {
  accessToken: string;
  expiresAt: number;
  session: string; // encrypted refresh token blob from Cloudflare Worker (empty in GIS-only mode)
}

export type SyncStatus =
  | 'local'
  | 'connecting'
  | 'synced'
  | 'saving'
  | 'conflict'
  | 'error'
  | 'expired'
  | 'readonly';

export interface ConnectedSheet {
  id: string;
  name: string;
  canEdit: boolean;
  revision?: string;
}
