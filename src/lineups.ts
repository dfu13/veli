import { computeAllStats } from './ranking';
import type { AllStats, Player, VeliState } from './types';

export type LineupRole = 'Set' | 'Flex' | 'OH1' | 'M1' | 'Oppo' | 'OH2' | 'M2';

export const ROLES_6: LineupRole[] = ['Set', 'OH1', 'M1', 'Oppo', 'OH2', 'M2'];
export const ROLES_7: LineupRole[] = ['Set', 'Flex', 'OH1', 'M1', 'Oppo', 'OH2', 'M2'];

export interface CourtSlot {
  player: Player;
  role: LineupRole;
}

export interface SubRotationDetail {
  rotationNumber: number; // 1..6 or 1..7 in optimized play order
  phase: 'Serve' | 'Receive';
  frontRow: [CourtSlot, CourtSlot, CourtSlot]; // Z4 (FL), Z3 (FM), Z2 (FR)
  backRow: [CourtSlot, CourtSlot, CourtSlot]; // Z5 (BL), Z6 (BM), Z1 (BR / Server)
  bench: CourtSlot | null;
  activeSetter: CourtSlot | null;
  receivers: [CourtSlot, CourtSlot, CourtSlot]; // Left, Middle, Right passers/defenders
  pulledBack: CourtSlot | null; // Front-row OH/Oppo pulled back when setter is hidden
  attackers: CourtSlot[]; // Front-row hitters excluding active setter
  passingScore: number;
  hittingScore: number;
  hasAdjacentWeakReceivers: boolean;
}

export interface LineupRecommendation {
  /** Base lineup in role order: Set -> (Flex ->) OH1 -> M1 -> Oppo -> OH2 -> M2 */
  slots: CourtSlot[];
  /** Starting rotation offset into `slots` so lowest-scored rotations are at the end */
  startOffset: number;
  /** Starting court layout for Rotation 1 (optimized startOffset) */
  startingFrontRow: [CourtSlot, CourtSlot, CourtSlot]; // FL (Z4), FM (Z3), FR (Z2)
  startingBackRow: [CourtSlot, CourtSlot, CourtSlot]; // BL (Z5), BM (Z6), BR/Server (Z1)
  startingBench: CourtSlot | null;
  avgPassing: number;
  avgHitting: number;
  receiveAdjWeakCount: number;
  serveAdjWeakCount: number;
  weakestReceivers: [Player, Player];
  /** All 12 (for 6 players) or 14 (for 7 players) rotations in optimized play order */
  rotations: SubRotationDetail[];
}

export interface LineupAnalysisResult {
  ok: true;
  playerCount: 6 | 7;
  evaluatedCount: number;
  bestPassing: LineupRecommendation;
  bestHitting: LineupRecommendation;
}

export interface LineupAnalysisError {
  ok: false;
  reason: string;
}

export type LineupResult = LineupAnalysisResult | LineupAnalysisError;

interface PlayerScores {
  player: Player;
  passing: number;
  hitting: number;
  blocking: number | null;
  setting: number | null;
}

function getScoreMap(state: VeliState, stats: AllStats, playerIds: string[]): Record<string, PlayerScores> {
  const map: Record<string, PlayerScores> = {};
  for (const id of playerIds) {
    const p = state.players[id];
    if (!p) continue;
    const item = stats.overallMap[id];
    map[id] = {
      player: p,
      passing: item?.dims.passing?.score ?? 0,
      hitting: item?.dims.hitting?.score ?? 0,
      blocking: item?.dims.blocking?.score ?? null,
      setting: item?.dims.setting?.score ?? null,
    };
  }
  return map;
}

interface ReceiveOption {
  pulled: CourtSlot;
  line: [CourtSlot, CourtSlot, CourtSlot]; // Left, Middle, Right
}

/**
 * Overlap-legal serve-receive formations when the active setter is hidden from the back row:
 * - Setter in Z1 (backRow[2]): pull either Oppo (Z4 -> Left) or OH1 (Z2 -> Right)
 * - Setter in Z6 (backRow[1]): pull OH2 only (Z4 -> Left or Middle)
 * - Setter in Z5 (backRow[0]): pull either OH2 (Z3 -> Left or Middle) or Oppo (Z2 -> Right or Middle)
 * Falls back gracefully for 7-player bench-setter rotation if a backup setter is back-row.
 */
function getReceiveOptions(
  setterBackIdx: number,
  frontRow: [CourtSlot, CourtSlot, CourtSlot], // [Z4 (FL), Z3 (FM), Z2 (FR)]
  backRow: [CourtSlot, CourtSlot, CourtSlot], // [Z5 (BL), Z6 (BM), Z1 (BR)]
): ReceiveOption[] {
  const [z5, z6, z1] = backRow;
  const options: ReceiveOption[] = [];

  if (setterBackIdx === 2) {
    // Setter in Z1 (BR): remaining back row is Z5 (L), Z6 (M)
    const oppo = frontRow.find((s) => s.role === 'Oppo');
    const oh1 = frontRow.find((s) => s.role === 'OH1');
    if (oppo) options.push({ pulled: oppo, line: [oppo, z5, z6] });
    if (oh1) options.push({ pulled: oh1, line: [z5, z6, oh1] });
  } else if (setterBackIdx === 1) {
    // Setter in Z6 (BM): remaining back row is Z5 (L), Z1 (R) — only OH2 pulls back
    const oh2 = frontRow.find((s) => s.role === 'OH2');
    if (oh2) {
      options.push({ pulled: oh2, line: [oh2, z5, z1] });
      options.push({ pulled: oh2, line: [z5, oh2, z1] });
    }
  } else if (setterBackIdx === 0) {
    // Setter in Z5 (BL): remaining back row is Z6 (M), Z1 (R)
    const oh2 = frontRow.find((s) => s.role === 'OH2');
    const oppo = frontRow.find((s) => s.role === 'Oppo');
    if (oh2) {
      options.push({ pulled: oh2, line: [oh2, z6, z1] });
      options.push({ pulled: oh2, line: [z6, oh2, z1] });
    }
    if (oppo) {
      options.push({ pulled: oppo, line: [z6, z1, oppo] });
      options.push({ pulled: oppo, line: [z6, oppo, z1] });
    }
  }

  // Fallback for 7-player rotation when designated Set is on bench and a backup setter is back-row
  if (!options.length) {
    const fallbackPool = frontRow.filter(
      (s) => s.role === 'OH1' || s.role === 'OH2' || s.role === 'Oppo' || s.role === 'Flex',
    );
    const pool = fallbackPool.length ? fallbackPool : frontRow;
    for (const cand of pool) {
      const line: [CourtSlot, CourtSlot, CourtSlot] = [z5, z6, z1];
      line[setterBackIdx] = cand;
      options.push({ pulled: cand, line });
    }
  }

  return options;
}

function isAdjacentPair(line: [CourtSlot, CourtSlot, CourtSlot], idA: string, idB: string): boolean {
  const [l, m, r] = line;
  const lid = l.player.id;
  const mid = m.player.id;
  const rid = r.player.id;
  return (
    (lid === idA && mid === idB) ||
    (lid === idB && mid === idA) ||
    (mid === idA && rid === idB) ||
    (mid === idB && rid === idA)
  );
}

interface RawRotationEval {
  serve: SubRotationDetail;
  receive: SubRotationDetail;
  avgPass: number;
  avgHit: number;
}

function evaluatePermutation(
  orderedIds: string[],
  roles: LineupRole[],
  scoreMap: Record<string, PlayerScores>,
): {
  slots: CourtSlot[];
  rawRotations: RawRotationEval[];
  avgPassing: number;
  avgHitting: number;
  receiveAdjWeakCount: number;
  serveAdjWeakCount: number;
  weakestReceivers: [Player, Player];
} {
  const n = orderedIds.length;
  const slots: CourtSlot[] = orderedIds.map((id, i) => ({
    player: scoreMap[id].player,
    role: roles[i],
  }));

  // Identify the two lowest-scored receivers among non-setter players
  const nonSetterIds = orderedIds.slice(1);
  const sortedByPass = [...nonSetterIds].sort((a, b) => {
    const diff = scoreMap[a].passing - scoreMap[b].passing;
    return diff !== 0 ? diff : a.localeCompare(b);
  });
  const weakA = sortedByPass[0];
  const weakB = sortedByPass[1];

  const rawRotations: RawRotationEval[] = [];
  let totalPassing = 0;
  let totalHitting = 0;
  let receiveAdjWeakCount = 0;
  let serveAdjWeakCount = 0;

  for (let r = 0; r < n; r++) {
    // Clockwise rotation:
    // 6 players: Z4 -> Z3 -> Z2 -> Z1 (Serve) -> Z6 -> Z5 -> Z4
    // 7 players: Z4 -> Z3 -> Z2 -> Bench -> Z1 (Serve) -> Z6 -> Z5 -> Z4 (sub in on serve)
    const z1 = slots[(r + 0) % n];
    const bench = n === 7 ? slots[(r + 1) % n] : null;
    const z2 = slots[(r + (n === 7 ? 2 : 1)) % n];
    const z3 = slots[(r + (n === 7 ? 3 : 2)) % n];
    const z4 = slots[(r + (n === 7 ? 4 : 3)) % n];
    const z5 = slots[(r + (n === 7 ? 5 : 4)) % n];
    const z6 = slots[(r + (n === 7 ? 6 : 5)) % n];

    const frontRow: [CourtSlot, CourtSlot, CourtSlot] = [z4, z3, z2];
    const backRow: [CourtSlot, CourtSlot, CourtSlot] = [z5, z6, z1];
    const onCourt = [z1, z2, z3, z4, z5, z6];

    // Active setter: designated Setter if on court; otherwise best on-court player with a setting score (Flex preferred on ties)
    let activeSetter: CourtSlot | null = onCourt.find((s) => s.role === 'Set') ?? null;
    if (!activeSetter) {
      let bestScore = -1;
      for (const s of onCourt) {
        const setScore = scoreMap[s.player.id].setting;
        if (setScore !== null) {
          const isBetter =
            setScore > bestScore ||
            (setScore === bestScore && s.role === 'Flex' && activeSetter?.role !== 'Flex');
          if (isBetter) {
            bestScore = setScore;
            activeSetter = s;
          }
        }
      }
    }

    // Front-row attackers (exclude active setter) * setter's setting score
    const attackers = frontRow.filter((s) => !activeSetter || s.player.id !== activeSetter.player.id);
    const setterVal = activeSetter ? (scoreMap[activeSetter.player.id].setting ?? 0) : 0;
    const frontHitSum = attackers.reduce((sum, s) => sum + scoreMap[s.player.id].hitting, 0);
    const hittingScore = Math.round(frontHitSum * setterVal * 100) / 100;

    // 1. SERVING phase: back line [Z5, Z6, Z1] defends
    const serveReceivers: [CourtSlot, CourtSlot, CourtSlot] = [z5, z6, z1];
    const servePassing =
      Math.round(
        (scoreMap[z5.player.id].passing + scoreMap[z6.player.id].passing + scoreMap[z1.player.id].passing) * 100,
      ) / 100;
    const serveWeakAdj = isAdjacentPair(serveReceivers, weakA, weakB);
    if (serveWeakAdj) serveAdjWeakCount++;

    // 2. RECEIVING phase: hide active setter if in back row using allowed pull-back options per zone
    let receiveReceivers: [CourtSlot, CourtSlot, CourtSlot] = [z5, z6, z1];
    let pulledBack: CourtSlot | null = null;
    const setterBackIdx = activeSetter ? backRow.findIndex((s) => s.player.id === activeSetter!.player.id) : -1;

    if (setterBackIdx !== -1) {
      const options = getReceiveOptions(setterBackIdx, frontRow, backRow);

      // Pick the option that avoids weak-receiver adjacency first, then maximizes passing score
      let bestPull = options[0].pulled;
      let bestLine = options[0].line;
      let bestAdj = true;
      let bestPass = -1;

      for (const opt of options) {
        const adj = isAdjacentPair(opt.line, weakA, weakB);
        const passSum =
          scoreMap[opt.line[0].player.id].passing +
          scoreMap[opt.line[1].player.id].passing +
          scoreMap[opt.line[2].player.id].passing;

        if ((!adj && bestAdj) || (adj === bestAdj && passSum > bestPass)) {
          bestPull = opt.pulled;
          bestLine = opt.line;
          bestAdj = adj;
          bestPass = passSum;
        }
      }

      pulledBack = bestPull;
      receiveReceivers = bestLine;
    }

    const receivePassing =
      Math.round(
        (scoreMap[receiveReceivers[0].player.id].passing +
          scoreMap[receiveReceivers[1].player.id].passing +
          scoreMap[receiveReceivers[2].player.id].passing) *
          100,
      ) / 100;
    const receiveWeakAdj = isAdjacentPair(receiveReceivers, weakA, weakB);
    if (receiveWeakAdj) receiveAdjWeakCount++;

    totalPassing += servePassing + receivePassing;
    totalHitting += hittingScore * 2; // both serve & receive sub-rotations

    const serve: SubRotationDetail = {
      rotationNumber: r + 1,
      phase: 'Serve',
      frontRow,
      backRow,
      bench,
      activeSetter,
      receivers: serveReceivers,
      pulledBack: null,
      attackers,
      passingScore: servePassing,
      hittingScore,
      hasAdjacentWeakReceivers: serveWeakAdj,
    };

    const receive: SubRotationDetail = {
      rotationNumber: r + 1,
      phase: 'Receive',
      frontRow,
      backRow,
      bench,
      activeSetter,
      receivers: receiveReceivers,
      pulledBack,
      attackers,
      passingScore: receivePassing,
      hittingScore,
      hasAdjacentWeakReceivers: receiveWeakAdj,
    };

    rawRotations.push({
      serve,
      receive,
      avgPass: (servePassing + receivePassing) / 2,
      avgHit: hittingScore,
    });
  }

  const totalSubRotations = n * 2;
  return {
    slots,
    rawRotations,
    avgPassing: Math.round((totalPassing / totalSubRotations) * 100) / 100,
    avgHitting: Math.round((totalHitting / totalSubRotations) * 100) / 100,
    receiveAdjWeakCount,
    serveAdjWeakCount,
    weakestReceivers: [scoreMap[weakA].player, scoreMap[weakB].player],
  };
}

/**
 * Choose the starting rotation offset k (0..N-1) so highest-scored rotations come first
 * and lowest-scored rotations sit at the end (least likely to be repeated in a set).
 */
function pickBestStartOffset(
  rawRotations: RawRotationEval[],
  mode: 'passing' | 'hitting',
): number {
  const n = rawRotations.length;
  let bestOffset = 0;
  let bestWeighted = -Infinity;
  let bestLastMin = Infinity;

  for (let offset = 0; offset < n; offset++) {
    let weighted = 0;
    for (let t = 0; t < n; t++) {
      const rot = rawRotations[(offset + t) % n];
      const primary = mode === 'passing' ? rot.avgPass : rot.avgHit;
      const secondary = mode === 'passing' ? rot.avgHit * 0.001 : rot.avgPass * 0.001;
      // Weight earlier rotations higher (n, n-1, ..., 1) so lowest scores land at the end
      weighted += (n - t) * (primary + secondary);
    }
    const lastRot = rawRotations[(offset + n - 1) % n];
    const lastVal = mode === 'passing' ? lastRot.avgPass : lastRot.avgHit;

    if (
      weighted > bestWeighted + 1e-9 ||
      (Math.abs(weighted - bestWeighted) <= 1e-9 && lastVal < bestLastMin)
    ) {
      bestWeighted = weighted;
      bestLastMin = lastVal;
      bestOffset = offset;
    }
  }
  return bestOffset;
}

function buildRecommendation(
  evalData: ReturnType<typeof evaluatePermutation>,
  mode: 'passing' | 'hitting',
): LineupRecommendation {
  const n = evalData.slots.length;
  const startOffset = pickBestStartOffset(evalData.rawRotations, mode);

  const rotations: SubRotationDetail[] = [];
  for (let t = 0; t < n; t++) {
    const raw = evalData.rawRotations[(startOffset + t) % n];
    rotations.push({ ...raw.receive, rotationNumber: t + 1 });
    rotations.push({ ...raw.serve, rotationNumber: t + 1 });
  }

  const firstRot = evalData.rawRotations[startOffset];
  return {
    slots: evalData.slots,
    startOffset,
    startingFrontRow: firstRot.serve.frontRow,
    startingBackRow: firstRot.serve.backRow,
    startingBench: firstRot.serve.bench,
    avgPassing: evalData.avgPassing,
    avgHitting: evalData.avgHitting,
    receiveAdjWeakCount: evalData.receiveAdjWeakCount,
    serveAdjWeakCount: evalData.serveAdjWeakCount,
    weakestReceivers: evalData.weakestReceivers,
    rotations,
  };
}

/** Generate all valid permutations of `ids` satisfying Setter (setting score) and Middles (blocking score). */
function forEachValidPermutation(
  ids: string[],
  scoreMap: Record<string, PlayerScores>,
  middleIndices: [number, number],
  visit: (perm: string[]) => void,
): void {
  const n = ids.length;
  const used = new Array<boolean>(n).fill(false);
  const current = new Array<string>(n);
  const [m1Idx, m2Idx] = middleIndices;

  function backtrack(pos: number): void {
    if (pos === n) {
      visit(current);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const id = ids[i];
      const sc = scoreMap[id];

      // Position 0 is always Setter -> must have a setting score
      if (pos === 0 && sc.setting === null) continue;
      // Middle positions must have a blocking score
      if ((pos === m1Idx || pos === m2Idx) && sc.blocking === null) continue;

      used[i] = true;
      current[pos] = id;
      backtrack(pos + 1);
      used[i] = false;
    }
  }

  backtrack(0);
}

function isBetterForPassing(
  cand: ReturnType<typeof evaluatePermutation>,
  best: ReturnType<typeof evaluatePermutation> | null,
): boolean {
  if (!best) return true;
  // 1. Avoid placing the 2 lowest-scored receivers next to each other on receive
  if (cand.receiveAdjWeakCount !== best.receiveAdjWeakCount) {
    return cand.receiveAdjWeakCount < best.receiveAdjWeakCount;
  }
  // 2. Highest average passing score across all 12 or 14 rotations
  if (Math.abs(cand.avgPassing - best.avgPassing) > 1e-6) {
    return cand.avgPassing > best.avgPassing;
  }
  // 3. Avoid weak receivers next to each other on serve defense too
  if (cand.serveAdjWeakCount !== best.serveAdjWeakCount) {
    return cand.serveAdjWeakCount < best.serveAdjWeakCount;
  }
  // 4. Tie-break by average hitting score
  return cand.avgHitting > best.avgHitting + 1e-6;
}

function isBetterForHitting(
  cand: ReturnType<typeof evaluatePermutation>,
  best: ReturnType<typeof evaluatePermutation> | null,
): boolean {
  if (!best) return true;
  // 1. Highest average hitting score across all 12 or 14 rotations
  if (Math.abs(cand.avgHitting - best.avgHitting) > 1e-6) {
    return cand.avgHitting > best.avgHitting;
  }
  // 2. Avoid placing the 2 lowest-scored receivers next to each other on receive
  if (cand.receiveAdjWeakCount !== best.receiveAdjWeakCount) {
    return cand.receiveAdjWeakCount < best.receiveAdjWeakCount;
  }
  // 3. Tie-break by average passing score
  if (Math.abs(cand.avgPassing - best.avgPassing) > 1e-6) {
    return cand.avgPassing > best.avgPassing;
  }
  // 4. Avoid weak receivers next to each other on serve defense too
  return cand.serveAdjWeakCount < best.serveAdjWeakCount;
}

export function computeOptimalLineups(state: VeliState, selectedPlayerIds: string[]): LineupResult {
  const uniqueIds = Array.from(new Set(selectedPlayerIds)).filter((id) => Boolean(state.players[id]));

  if (uniqueIds.length !== 6 && uniqueIds.length !== 7) {
    return { ok: false, reason: 'Select 6 or 7 players to generate optimal lineups.' };
  }

  const stats = computeAllStats(state);
  const scoreMap = getScoreMap(state, stats, uniqueIds);

  const setters = uniqueIds.filter((id) => scoreMap[id].setting !== null);
  const blockers = uniqueIds.filter((id) => scoreMap[id].blocking !== null);

  if (setters.length < 1) {
    return {
      ok: false,
      reason: 'At least 1 selected player needs a Setting rank to fill the Setter position.',
    };
  }
  if (blockers.length < 2) {
    return {
      ok: false,
      reason: 'At least 2 selected players need a Blocking rank to fill both Middle positions.',
    };
  }

  const isSeven = uniqueIds.length === 7;
  const roles = isSeven ? ROLES_7 : ROLES_6;
  const middleIndices: [number, number] = isSeven ? [3, 6] : [2, 5];

  let bestPassEval: ReturnType<typeof evaluatePermutation> | null = null;
  let bestHitEval: ReturnType<typeof evaluatePermutation> | null = null;
  let evaluatedCount = 0;

  forEachValidPermutation(uniqueIds, scoreMap, middleIndices, (perm) => {
    evaluatedCount++;
    const ev = evaluatePermutation(perm, roles, scoreMap);
    if (isBetterForPassing(ev, bestPassEval)) bestPassEval = ev;
    if (isBetterForHitting(ev, bestHitEval)) bestHitEval = ev;
  });

  if (!bestPassEval || !bestHitEval || evaluatedCount === 0) {
    return {
      ok: false,
      reason: 'Need 3 distinct players who can fill Setter (Setting rank) and both Middles (Blocking rank).',
    };
  }

  return {
    ok: true,
    playerCount: isSeven ? 7 : 6,
    evaluatedCount,
    bestPassing: buildRecommendation(bestPassEval, 'passing'),
    bestHitting: buildRecommendation(bestHitEval, 'hitting'),
  };
}
