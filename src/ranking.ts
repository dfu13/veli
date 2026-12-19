import type {
  AllStats,
  DimensionKey,
  DimensionStat,
  Player,
  PlayerOverallItem,
  RankingsMap,
  TierKey,
  VeliState,
} from './types';

export const LOCAL_STATE_KEY = 'veli_local_state_v1';

export const DIM_ORDER: DimensionKey[] = [
  'passing',
  'hitting',
  'serving',
  'blocking',
  'setting',
];

export const DIM_META: Record<
  DimensionKey,
  { key: DimensionKey; label: string; short: string; prompt: string; badgeClass: string }
> = {
  passing: { key: 'passing', label: 'Passing', short: 'Pass', prompt: 'Better passer?', badgeClass: 'dim-passing' },
  hitting: { key: 'hitting', label: 'Hitting', short: 'Hit', prompt: 'Better hitter?', badgeClass: 'dim-hitting' },
  serving: { key: 'serving', label: 'Serving', short: 'Srv', prompt: 'Better server?', badgeClass: 'dim-serving' },
  blocking: { key: 'blocking', label: 'Blocking', short: 'Blk', prompt: 'Better blocker?', badgeClass: 'dim-blocking' },
  setting: { key: 'setting', label: 'Setting', short: 'Set', prompt: 'Better setter?', badgeClass: 'dim-setting' },
};

/** Leaderboard order (top to bottom): Good -> Okay -> Bad. */
export const TIER_ORDER: TierKey[] = ['elite', 'solid', 'developing'];

/** Picker button order (left to right): Bad -> Okay -> Good. */
export const TIER_PICKER_ORDER: TierKey[] = ['developing', 'solid', 'elite'];

export const TIERS: Record<
  TierKey,
  {
    key: TierKey;
    label: string;
    min: number;
    max: number;
    solo: number;
    ringClass: string;
    bgClass: string;
    textClass: string;
  }
> = {
  elite: {
    key: 'elite',
    label: 'Good',
    min: 7.5,
    max: 9.9,
    solo: 8.8,
    ringClass: 'tier-good-ring',
    bgClass: 'tier-good-bg',
    textClass: 'tier-good-text',
  },
  solid: {
    key: 'solid',
    label: 'Okay',
    min: 4.5,
    max: 7.4,
    solo: 6.2,
    ringClass: 'tier-okay-ring',
    bgClass: 'tier-okay-bg',
    textClass: 'tier-okay-text',
  },
  developing: {
    key: 'developing',
    label: 'Bad',
    min: 1.0,
    max: 4.4,
    solo: 3.0,
    ringClass: 'tier-bad-ring',
    bgClass: 'tier-bad-bg',
    textClass: 'tier-bad-text',
  },
};

export function emptyRankings(): RankingsMap {
  return {
    passing: { elite: [], solid: [], developing: [] },
    hitting: { elite: [], solid: [], developing: [] },
    serving: { elite: [], solid: [], developing: [] },
    blocking: { elite: [], solid: [], developing: [] },
    setting: { elite: [], solid: [], developing: [] },
  };
}

export function createEmptyState(): VeliState {
  return {
    players: {},
    rankings: emptyRankings(),
    history: [],
  };
}

export function createSampleState(): VeliState {
  const now = Date.now();
  const players: Record<string, Player> = {
    p1: { id: 'p1', name: 'Maya Chen', createdAt: now - 800000 },
    p2: { id: 'p2', name: 'Elena Morales', createdAt: now - 750000 },
    p3: { id: 'p3', name: 'Marcus Vance', createdAt: now - 700000 },
    p4: { id: 'p4', name: 'Devon Brooks', createdAt: now - 650000 },
    p5: { id: 'p5', name: 'Sora Takahashi', createdAt: now - 600000 },
    p6: { id: 'p6', name: 'Jordan Kim', createdAt: now - 550000 },
    p7: { id: 'p7', name: 'Caleb Ortiz', createdAt: now - 500000 },
    p8: { id: 'p8', name: 'Priya Nair', createdAt: now - 450000 },
  };

  const rankings: RankingsMap = {
    passing: { elite: ['p2', 'p1', 'p8'], solid: ['p5', 'p6', 'p4'], developing: ['p3', 'p7'] },
    hitting: { elite: ['p3', 'p1', 'p4'], solid: ['p7', 'p6'], developing: ['p5', 'p8', 'p2'] },
    serving: { elite: ['p3', 'p1', 'p5'], solid: ['p4', 'p2', 'p6'], developing: ['p8', 'p7'] },
    blocking: { elite: ['p7', 'p3', 'p4'], solid: ['p1', 'p6'], developing: ['p5', 'p2', 'p8'] },
    setting: { elite: ['p5', 'p1'], solid: ['p2', 'p6', 'p8'], developing: ['p4', 'p3', 'p7'] },
  };

  const history = [
    { id: 'h1', timestamp: now - 3600000 * 3, text: 'Ranked Maya Chen across all 5 skills', dim: 'overall' as const, playerId: 'p1' },
    { id: 'h2', timestamp: now - 3600000 * 2, text: 'Ranked Elena Morales #1 in Passing (9.9)', dim: 'passing' as const, playerId: 'p2' },
    { id: 'h3', timestamp: now - 3600000 * 1, text: 'Ranked Marcus Vance #1 in Hitting (9.9) & Serving (9.9)', dim: 'hitting' as const, playerId: 'p3' },
  ];

  return { players, rankings, history };
}

export function normalizeState(raw: unknown): VeliState {
  if (!raw || typeof raw !== 'object') return createEmptyState();
  const obj = raw as Record<string, unknown>;
  const players: Record<string, Player> = {};

  if (obj.players && typeof obj.players === 'object') {
    for (const val of Object.values(obj.players as Record<string, unknown>)) {
      if (val && typeof val === 'object') {
        const p = val as Record<string, unknown>;
        if (typeof p.id === 'string' && typeof p.name === 'string' && p.name.trim()) {
          players[p.id] = {
            id: p.id,
            name: p.name.trim(),
            createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
          };
        }
      }
    }
  }

  const rankings = emptyRankings();
  if (obj.rankings && typeof obj.rankings === 'object') {
    const srcRankings = obj.rankings as Record<string, unknown>;
    for (const dim of DIM_ORDER) {
      const dimSrc = srcRankings[dim];
      if (dimSrc && typeof dimSrc === 'object') {
        const seen = new Set<string>();
        for (const tier of TIER_ORDER) {
          const list = (dimSrc as Record<string, unknown>)[tier];
          if (Array.isArray(list)) {
            rankings[dim][tier] = list.filter(
              (id): id is string =>
                typeof id === 'string' && Boolean(players[id]) && !seen.has(id) && Boolean(seen.add(id)),
            );
          }
        }
      }
    }
  }

  const history = Array.isArray(obj.history)
    ? obj.history
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
        .map((h) => ({
          id: typeof h.id === 'string' ? h.id : 'h_' + Math.random().toString(36).slice(2, 8),
          timestamp: typeof h.timestamp === 'number' ? h.timestamp : Date.now(),
          text: typeof h.text === 'string' ? h.text : '',
          dim: (DIM_ORDER.includes(h.dim as DimensionKey) ? h.dim : 'overall') as DimensionKey | 'overall',
          playerId: typeof h.playerId === 'string' ? h.playerId : '',
        }))
        .filter((h) => Boolean(h.text))
        .slice(0, 60)
    : [];

  return { players, rankings, history };
}

export function loadLocalState(): VeliState {
  try {
    const raw = window.localStorage.getItem(LOCAL_STATE_KEY);
    if (raw) return normalizeState(JSON.parse(raw));
  } catch {
    // ignore storage errors
  }
  return createEmptyState();
}

export function saveLocalState(state: VeliState): void {
  try {
    window.localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function computeScoreForIndex(tierKey: TierKey, index: number, totalInTier: number): number {
  const cfg = TIERS[tierKey];
  if (totalInTier <= 1) return cfg.solo;
  const ratio = index / (totalInTier - 1);
  return Math.round((cfg.max - ratio * (cfg.max - cfg.min)) * 10) / 10;
}

export function computeDimensionStats(state: VeliState, dim: DimensionKey): Record<string, DimensionStat> {
  const buckets = state.rankings[dim];
  const map: Record<string, DimensionStat> = {};
  let globalRank = 0;
  const total = TIER_ORDER.reduce((sum, t) => sum + buckets[t].length, 0);

  for (const tierKey of TIER_ORDER) {
    const list = buckets[tierKey];
    const n = list.length;
    for (let i = 0; i < n; i++) {
      globalRank++;
      map[list[i]] = {
        rank: globalRank,
        total,
        tier: tierKey,
        tierIndex: i,
        tierSize: n,
        score: computeScoreForIndex(tierKey, i, n),
      };
    }
  }
  return map;
}

export function computeAllStats(state: VeliState): AllStats {
  const byDim = {} as Record<DimensionKey, Record<string, DimensionStat>>;
  for (const d of DIM_ORDER) {
    byDim[d] = computeDimensionStats(state, d);
  }

  const overallList: PlayerOverallItem[] = Object.values(state.players).map((p) => {
    const dims = {} as Record<DimensionKey, DimensionStat | null>;
    const scores: number[] = [];

    for (const d of DIM_ORDER) {
      dims[d] = byDim[d][p.id] || null;
      if (dims[d]) scores.push(dims[d]!.score);
    }

    const overallScore = scores.length
      ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
      : null;

    let overallTier: TierKey | null = null;
    if (overallScore !== null) {
      if (overallScore >= 7.5) overallTier = 'elite';
      else if (overallScore >= 4.5) overallTier = 'solid';
      else overallTier = 'developing';
    }

    return {
      player: p,
      dims,
      rankedCount: scores.length,
      overallScore,
      overallTier,
      overallRank: null,
    };
  });

  overallList.sort((a, b) => {
    if (a.overallScore === null && b.overallScore === null) return a.player.name.localeCompare(b.player.name);
    if (a.overallScore === null) return 1;
    if (b.overallScore === null) return -1;
    if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
    if (b.rankedCount !== a.rankedCount) return b.rankedCount - a.rankedCount;
    return a.player.name.localeCompare(b.player.name);
  });

  const overallMap: Record<string, PlayerOverallItem> = {};
  let rankCounter = 0;
  for (const item of overallList) {
    item.overallRank = item.overallScore !== null ? ++rankCounter : null;
    overallMap[item.player.id] = item;
  }

  return { byDim, overallList, overallMap };
}

export function removePlayerFromDimension(
  state: VeliState,
  playerId: string,
  dim: DimensionKey,
): { tier: TierKey; index: number } | null {
  for (const t of TIER_ORDER) {
    const idx = state.rankings[dim][t].indexOf(playerId);
    if (idx !== -1) {
      state.rankings[dim][t].splice(idx, 1);
      return { tier: t, index: idx };
    }
  }
  return null;
}

export function addHistory(
  state: VeliState,
  text: string,
  dim: DimensionKey | 'overall',
  playerId: string,
): void {
  state.history.unshift({
    id: 'h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    timestamp: Date.now(),
    text,
    dim,
    playerId,
  });
  if (state.history.length > 60) state.history.length = 60;
}

export interface DuelPair {
  dim: DimensionKey;
  leftId: string;
  rightId: string;
  key: string;
}

export function pickNextDuel(
  state: VeliState,
  duelDim: DimensionKey | 'mixed',
  lastDuelKey: string | null,
): DuelPair | null {
  const dims = duelDim === 'mixed' ? DIM_ORDER : [duelDim];
  const candidates: Array<{ dim: DimensionKey; higherId: string; lowerId: string; key: string; weight: number }> = [];

  for (const dim of dims) {
    const ordered: string[] = [];
    for (const t of TIER_ORDER) {
      for (const id of state.rankings[dim][t]) ordered.push(id);
    }
    if (ordered.length < 2) continue;

    for (let i = 0; i < ordered.length; i++) {
      for (let gap = 1; gap <= 3 && i + gap < ordered.length; gap++) {
        const a = ordered[i];
        const b = ordered[i + gap];
        const key = `${dim}:${[a, b].sort().join(':')}`;
        candidates.push({ dim, higherId: a, lowerId: b, key, weight: gap === 1 ? 4 : gap === 2 ? 2 : 1 });
      }
    }
  }

  if (!candidates.length) return null;
  let pool = candidates.filter((c) => c.key !== lastDuelKey);
  if (!pool.length) pool = candidates;

  const totalWeight = pool.reduce((sum, c) => sum + c.weight, 0);
  let r = Math.random() * totalWeight;
  let chosen = pool[0];
  for (const c of pool) {
    r -= c.weight;
    if (r <= 0) {
      chosen = c;
      break;
    }
  }

  const flip = Math.random() < 0.5;
  return {
    dim: chosen.dim,
    leftId: flip ? chosen.lowerId : chosen.higherId,
    rightId: flip ? chosen.higherId : chosen.lowerId,
    key: chosen.key,
  };
}

/**
 * Deterministic fingerprint of VeliState that stays invariant across
 * Google Sheets write -> read round trips, used for conflict detection.
 */
export function computeStateFingerprint(state: VeliState): string {
  const validPlayers = new Map<string, [string, string, number]>();
  for (const p of Object.values(state.players)) {
    const id = String(p.id || '').trim();
    const name = String(p.name || '').trim();
    const createdAt = Number.isFinite(Number(p.createdAt)) ? Number(p.createdAt) : 0;
    if (id && name) {
      validPlayers.set(id, [id, name, createdAt]);
    }
  }

  const players = Array.from(validPlayers.values()).sort((a, b) => a[0].localeCompare(b[0]));

  const rankings = DIM_ORDER.map((dim) => {
    const seen = new Set<string>();
    return TIER_ORDER.map((tier) => {
      const raw = state.rankings[dim]?.[tier] || [];
      const out: string[] = [];
      for (const rawPid of raw) {
        const pid = String(rawPid || '').trim();
        if (pid && validPlayers.has(pid) && !seen.has(pid)) {
          seen.add(pid);
          out.push(pid);
        }
      }
      return out;
    });
  });

  const history = (state.history || [])
    .slice(0, 60)
    .map((h) => {
      const id = String(h.id || '').trim();
      const timestamp = Number.isFinite(Number(h.timestamp)) ? Number(h.timestamp) : 0;
      const rawDim = String(h.dim || '').trim().toLowerCase();
      const dim = DIM_ORDER.includes(rawDim as DimensionKey) ? rawDim : 'overall';
      const playerId = String(h.playerId || '').trim();
      const text = String(h.text || '').trim();
      return id && text ? ([id, timestamp, dim, playerId, text] as const) : null;
    })
    .filter((entry): entry is readonly [string, number, string, string, string] => entry !== null);

  return JSON.stringify({ players, rankings, history });
}
