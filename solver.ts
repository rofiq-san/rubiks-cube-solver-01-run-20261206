// solver.ts — a Kociemba two-phase Rubik's Cube solver, written from scratch
// for the make.fun "Rubik's Cube Solver 6 Dec" bounty.
//
// The algorithm is Herbert Kociemba's two-phase algorithm, which the bounty
// itself names: phase 1 drives the cube into the subgroup H = <U, D, R2, F2,
// L2, B2> (all corners/edges oriented, slice edges in the slice), phase 2
// solves inside H. Both phases are iterative-deepening DFS guided by
// pruning tables, generated here at runtime (nothing big is shipped: the
// repository stays far under the 1 MiB cap).
//
// What is mine here, and what is the problem's own definition:
//   - The 54-facelet net, the six face turns and the move names are the
//     problem's definition (the kit states them in its cube model's header,
//     and the checker replays moves with them), so they match exactly.
//   - The coordinates, the move tables, the pruning-table builder, and the
//     search are my own code: coordinates are combinadic ranks plus Lehmer
//     codes (not the kit baseline's permutation-index scheme); pruning tables
//     are built by a queue BFS (not the baseline's full-scan BFS); the search
//     enumerates phase-1 solutions depth by depth and runs phase 2 on each,
//     keeping the shortest total found inside a deterministic node budget
//     (the baseline stops at its first 22-move solution).
//
// Determinism: the search counts nodes, never the clock. Two executions with
// the same inputs write the same bytes. No Date, no Math.random, no I/O.

export const FACES = 'URFDLB';

export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

/** A cube in cubie form: corner/edge permutation and orientation. */
export interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

// ---------------------------------------------------------------------------
// Cube geometry: the 54-facelet net (Kociemba order U, R, F, D, L, B) and the
// six quarter-turn face moves, as cubie permutations + orientation deltas.
// ---------------------------------------------------------------------------

const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface FaceTurn {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

const Z8 = [0, 0, 0, 0, 0, 0, 0, 0];
const Z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

// The six face turns, in face order U, R, F, D, L, B.
const BASIC: FaceTurn[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: Z8.slice(), ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: Z12.slice() },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: Z12.slice() },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: Z8.slice(), ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: Z12.slice() },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: Z12.slice() },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function identityTurn(): FaceTurn {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: Z8.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: Z12.slice() };
}

/** Compose two turns: apply a, then b. (newCp[to] = a.cp[b.cp[to]], etc.) */
function composeTurn(a: FaceTurn, b: FaceTurn): FaceTurn {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const f = b.cp[to];
    cp[to] = a.cp[f];
    co[to] = (a.co[f] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const f = b.ep[to];
    ep[to] = a.ep[f];
    eo[to] = (a.eo[f] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face (m / 3) turned (m % 3) + 1 quarter turns.
const MOVES: FaceTurn[] = [];
for (let m = 0; m < 18; m++) {
  let mv = identityTurn();
  const face = BASIC[(m / 3) | 0];
  for (let k = 0; k <= m % 3; k++) mv = composeTurn(mv, face);
  MOVES.push(mv);
}

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

/** A quarter turn flips corner parity; a half turn does not. */
const PARITY_FLIP = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1];

/**
 * Moves allowed after a move of face `last` (0..5, 6 = none): no face twice
 * running, and opposite faces only in the order U D, R L, F B, so that no
 * sequence is tried twice with its opposite pair swapped.
 */
function allowedMoves(moves: number[]): number[][] {
  const out: number[][] = [];
  for (let last = 0; last <= 6; last++) {
    const list: number[] = [];
    for (const m of moves) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) list.push(m);
    }
    out.push(list);
  }
  return out;
}
const NEXT1 = allowedMoves([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
const NEXT2 = allowedMoves(MOVES2);

// ---------------------------------------------------------------------------
// Facelet string <-> cubie form.
// ---------------------------------------------------------------------------

export function solvedCube(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cubeToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

/** The cube a facelet string names, or null when it names none. */
export function parseCube(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

/** Apply move m to a cubie state, in place. */
export function applyMove(c: Cubie, m: number): void {
  const mv = MOVES[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const f = mv.cp[to];
    cp[to] = c.cp[f];
    co[to] = (c.co[f] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const f = mv.ep[to];
    ep[to] = c.ep[f];
    eo[to] = (c.eo[f] + mv.eo[to]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Small combinatorics: binomials, combinadic ranks, Lehmer codes.
// ---------------------------------------------------------------------------

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];

/** Rank of a k-subset: sorted positions p[0] < ... < p[k-1] -> sum C(p[i], i+1). */
function combRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += cnk(pos[i], i + 1);
  return r;
}

/** Inverse of combRank: rank -> sorted positions. */
function combUnrank(rank: number, k: number, out: number[]): void {
  let r = rank;
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (cnk(p + 1, i + 1) <= r) p++;
    out[i] = p;
    r -= cnk(p, i + 1);
  }
}

/** Lehmer code of seq, a permutation of `values` (given sorted). */
function lehmerRank(seq: number[], values: number[]): number {
  const k = seq.length;
  const used = new Array<boolean>(k).fill(false);
  let r = 0;
  for (let i = 0; i < k; i++) {
    const v = values.indexOf(seq[i]);
    let smaller = 0;
    for (let j = 0; j < v; j++) if (!used[j]) smaller++;
    r += smaller * FACT[k - 1 - i];
    used[v] = true;
  }
  return r;
}

/** Inverse of lehmerRank. */
function lehmerUnrank(rank: number, k: number, values: number[], out: number[]): void {
  const avail = values.slice();
  let r = rank;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const q = (r / f) | 0;
    r -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
}

// ---------------------------------------------------------------------------
// Coordinates. Each is a single number built from a combinadic rank (which
// slots hold the tracked pieces) times a factorial (their order there) plus
// a Lehmer code; orientation coordinates are plain base-3 / base-2 numbers.
// ---------------------------------------------------------------------------

const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE = 495; // C(12,4)
const N_SLICE_PERM = 24; // 4!
const N_URFtoDLF = 20160; // C(8,6) * 6!
const N_URtoDF = 20160; // C(8,6) * 6!, phase 2 only
const N_URtoUL = 1320; // C(12,3) * 3!
const N_UBtoDF = 1320; // C(12,3) * 3!

/** Combinadic rank of the positions {8,9,10,11} (slice pieces in slice slots). */
const SLICE_SOLVED_COMB = 494;

function twistOf(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
export { twistOf, flipOf, frtoBrOf, urfToDlfOf, urToDfOf, urToUlOf, ubToDfOf, cornerParity };
function setTwist(co: number[], v: number): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    s += co[i];
    v = (v / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function setFlip(eo: number[], v: number): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    s += eo[i];
    v = (v / 2) | 0;
  }
  eo[11] = (2 - (s % 2)) % 2;
}

/** FRtoBR: where the four slice edges (pieces 8..11) sit, and in what order. */
function frtoBrOf(ep: number[]): number {
  const pos: number[] = [];
  const seq: number[] = [];
  for (let j = 0; j < 12; j++)
    if (ep[j] >= 8) {
      pos.push(j);
      seq.push(ep[j] - 8);
    }
  return combRank(pos) * 24 + lehmerRank(seq, [0, 1, 2, 3]);
}
function setFrtoBr(ep: number[], idx: number): void {
  const perm = idx % 24;
  const comb = (idx / 24) | 0;
  const pos = [0, 0, 0, 0];
  combUnrank(comb, 4, pos);
  const seq = [0, 0, 0, 0];
  lehmerUnrank(perm, 4, [8, 9, 10, 11], seq);
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < 4; i++) ep[pos[i]] = seq[i];
}

/** URFtoDLF: where corners 0..5 sit, and in what order. */
function urfToDlfOf(cp: number[]): number {
  const pos: number[] = [];
  const seq: number[] = [];
  for (let j = 0; j < 8; j++)
    if (cp[j] >= 0 && cp[j] <= 5) {
      pos.push(j);
      seq.push(cp[j]);
    }
  return combRank(pos) * 720 + lehmerRank(seq, [0, 1, 2, 3, 4, 5]);
}
function setUrfToDlf(cp: number[], idx: number): void {
  const perm = idx % 720;
  const comb = (idx / 720) | 0;
  const pos = [0, 0, 0, 0, 0, 0];
  combUnrank(comb, 6, pos);
  const seq = [0, 0, 0, 0, 0, 0];
  lehmerUnrank(perm, 6, [0, 1, 2, 3, 4, 5], seq);
  for (let j = 0; j < 8; j++) cp[j] = -1;
  for (let i = 0; i < 6; i++) cp[pos[i]] = seq[i];
}

/**
 * URtoDF: where edges 0..5 sit, and in what order — but only inside phase 2.
 * There the six tracked edges are confined to the eight non-slice slots
 * (0..7; the slice slots 8..11 hold slice edges), so the combination part
 * ranges over C(8,6) = 28 and the coordinate over 28 * 720 = 20160 states.
 * It is meaningless on a general cube state; for those, URtoUL and UBtoDF
 * below are the coordinates that stay valid, and they merge into this one.
 */
function urToDfOf(ep: number[]): number {
  const pos: number[] = [];
  const seq: number[] = [];
  for (let j = 0; j < 8; j++)
    if (ep[j] >= 0 && ep[j] <= 5) {
      pos.push(j);
      seq.push(ep[j]);
    }
  return combRank(pos) * 720 + lehmerRank(seq, [0, 1, 2, 3, 4, 5]);
}
function setUrToDf(ep: number[], idx: number): void {
  const perm = idx % 720;
  const comb = (idx / 720) | 0;
  const pos = [0, 0, 0, 0, 0, 0];
  combUnrank(comb, 6, pos);
  const seq = [0, 0, 0, 0, 0, 0];
  lehmerUnrank(perm, 6, [0, 1, 2, 3, 4, 5], seq);
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < 6; i++) ep[pos[i]] = seq[i];
}

/** URtoUL: where edges 0..2 sit, and in what order. Valid on any cube. */
function urToUlOf(ep: number[]): number {
  const pos: number[] = [];
  const seq: number[] = [];
  for (let j = 0; j < 12; j++)
    if (ep[j] >= 0 && ep[j] <= 2) {
      pos.push(j);
      seq.push(ep[j]);
    }
  return combRank(pos) * 6 + lehmerRank(seq, [0, 1, 2]);
}
function setUrToUl(ep: number[], idx: number): void {
  const perm = idx % 6;
  const comb = (idx / 6) | 0;
  const pos = [0, 0, 0];
  combUnrank(comb, 3, pos);
  const seq = [0, 0, 0];
  lehmerUnrank(perm, 3, [0, 1, 2], seq);
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < 3; i++) ep[pos[i]] = seq[i];
}

/** UBtoDF: where edges 3..5 sit, and in what order. Valid on any cube. */
function ubToDfOf(ep: number[]): number {
  const pos: number[] = [];
  const seq: number[] = [];
  for (let j = 0; j < 12; j++)
    if (ep[j] >= 3 && ep[j] <= 5) {
      pos.push(j);
      seq.push(ep[j]);
    }
  return combRank(pos) * 6 + lehmerRank(seq, [3, 4, 5]);
}
function setUbToDf(ep: number[], idx: number): void {
  const perm = idx % 6;
  const comb = (idx / 6) | 0;
  const pos = [0, 0, 0];
  combUnrank(comb, 3, pos);
  const seq = [0, 0, 0];
  lehmerUnrank(perm, 3, [3, 4, 5], seq);
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < 3; i++) ep[pos[i]] = seq[i];
}

function cornerParity(cp: number[]): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------------------
// Tables: move tables, derived slice tables, and pruning tables (queue BFS).
// ---------------------------------------------------------------------------

interface Tables {
  twistMove: Int32Array;
  flipMove: Int32Array;
  frtoBrMove: Int32Array;
  urfToDlfMove: Int32Array;
  urToDfMove: Int32Array;
  urToUlMove: Int32Array;
  ubToDfMove: Int32Array;
  merge: Int32Array;
  sliceMove: Int32Array;
  slicePermMove: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  pUrToDf: Uint8Array;
  pUrfToDlf: Uint8Array;
}

let T: Tables | null = null;

function buildOriMoveTable(size: number, n: number, isCorner: boolean): Int32Array {
  const tab = new Int32Array(size * 18);
  const arr = new Array<number>(n);
  const out = new Array<number>(n);
  for (let i = 0; i < size; i++) {
    if (isCorner) setTwist(arr, i);
    else setFlip(arr, i);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      if (isCorner) {
        for (let to = 0; to < 8; to++) out[to] = (arr[mv.cp[to]] + mv.co[to]) % 3;
        tab[i * 18 + m] = twistOf(out);
      } else {
        for (let to = 0; to < 12; to++) out[to] = (arr[mv.ep[to]] + mv.eo[to]) % 2;
        tab[i * 18 + m] = flipOf(out);
      }
    }
  }
  return tab;
}

function buildPermMoveTable(
  size: number,
  n: number,
  setFn: (a: number[], i: number) => void,
  getFn: (a: number[]) => number,
  isCorner: boolean,
): Int32Array {
  const tab = new Int32Array(size * 18);
  const arr = new Array<number>(n);
  const out = new Array<number>(n);
  for (let i = 0; i < size; i++) {
    setFn(arr, i);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      if (isCorner) {
        for (let to = 0; to < 8; to++) out[to] = arr[mv.cp[to]];
      } else {
        for (let to = 0; to < 12; to++) out[to] = arr[mv.ep[to]];
      }
      tab[i * 18 + m] = getFn(out);
    }
  }
  return tab;
}

/** Breadth-first distances from the solved state, over `moves`. */
function buildPruning(size: number, solvedIdx: number, moves: number[], next: (idx: number, m: number) => number): Uint8Array {
  const tab = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  tab[solvedIdx] = 0;
  queue[0] = solvedIdx;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const d = tab[idx];
    for (let k = 0; k < moves.length; k++) {
      const j = next(idx, moves[k]);
      if (tab[j] === 255) {
        tab[j] = d + 1;
        queue[tail++] = j;
      }
    }
  }
  return tab;
}

export function initTables(): Tables {
  if (T !== null) return T;
  const twistMove = buildOriMoveTable(N_TWIST, 8, true);
  const flipMove = buildOriMoveTable(N_FLIP, 12, false);
  const frtoBrMove = buildPermMoveTable(11880, 12, setFrtoBr, frtoBrOf, false);
  const urfToDlfMove = buildPermMoveTable(N_URFtoDLF, 8, setUrfToDlf, urfToDlfOf, true);
  const urToDfMove = buildPermMoveTable(N_URtoDF, 12, setUrToDf, urToDfOf, false);
  const urToUlMove = buildPermMoveTable(N_URtoUL, 12, setUrToUl, urToUlOf, false);
  const ubToDfMove = buildPermMoveTable(N_UBtoDF, 12, setUbToDf, ubToDfOf, false);

  // Merge URtoUL x UBtoDF into the phase-2 URtoDF coordinate (-1 when the
  // two halves conflict, or when a tracked edge sits in a slice slot).
  const merge = new Int32Array(N_URtoUL * N_UBtoDF);
  {
    const ep = new Array<number>(12);
    const a = new Array<number>(12);
    const b = new Array<number>(12);
    for (let x = 0; x < N_URtoUL; x++) {
      setUrToUl(a, x);
      for (let y = 0; y < N_UBtoDF; y++) {
        setUbToDf(b, y);
        let bad = false;
        for (let j = 0; j < 12; j++) ep[j] = -1;
        for (let j = 0; j < 12; j++) {
          if (a[j] >= 0) {
            if (ep[j] >= 0) bad = true;
            ep[j] = a[j];
          }
          if (b[j] >= 0) {
            if (ep[j] >= 0) bad = true;
            ep[j] = b[j];
          }
        }
        if (!bad) for (let j = 8; j < 12; j++) if (ep[j] >= 0) bad = true;
        merge[x * N_UBtoDF + y] = bad ? -1 : urToDfOf(ep);
      }
    }
  }

  // Slice (combination) moves: the combination after a move depends only on
  // the combination before it, so any representative permutation will do.
  const sliceMove = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++)
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = (frtoBrMove[s * 24 * 18 + m] / 24) | 0;
  // Slice-permutation moves inside phase 2, where the combination is fixed
  // at the solved one (slice edges in slice slots).
  const slicePermMove = new Int32Array(N_SLICE_PERM * 18);
  for (let p = 0; p < N_SLICE_PERM; p++)
    for (let m = 0; m < 18; m++) slicePermMove[p * 18 + m] = frtoBrMove[(SLICE_SOLVED_COMB * 24 + p) * 18 + m] % 24;

  const allMoves = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  // Phase-1 pruning: (twist, slice) and (flip, slice). The solved state is
  // twist/flip 0 with slice combination 494.
  const sliceTwist = buildPruning(N_SLICE * N_TWIST, SLICE_SOLVED_COMB, allMoves, (idx, m) => {
    const slice = idx % N_SLICE;
    const twist = (idx / N_SLICE) | 0;
    return twistMove[twist * 18 + m] * N_SLICE + sliceMove[slice * 18 + m];
  });
  const sliceFlip = buildPruning(N_SLICE * N_FLIP, SLICE_SOLVED_COMB, allMoves, (idx, m) => {
    const slice = idx % N_SLICE;
    const flip = (idx / N_SLICE) | 0;
    return flipMove[flip * 18 + m] * N_SLICE + sliceMove[slice * 18 + m];
  });
  // Phase-2 pruning: (edge perm, slice perm, parity) and (corner perm,
  // slice perm, parity), over phase-2 moves only. Solved state is index 0.
  const pUrToDf = buildPruning(N_URtoDF * N_SLICE_PERM * 2, 0, MOVES2, (idx, m) => {
    const par = idx % 2;
    const sper = ((idx / 2) | 0) % N_SLICE_PERM;
    const c = (idx / 2 / N_SLICE_PERM) | 0;
    return (urToDfMove[c * 18 + m] * N_SLICE_PERM + slicePermMove[sper * 18 + m]) * 2 + (par ^ PARITY_FLIP[m]);
  });
  const pUrfToDlf = buildPruning(N_URFtoDLF * N_SLICE_PERM * 2, 0, MOVES2, (idx, m) => {
    const par = idx % 2;
    const sper = ((idx / 2) | 0) % N_SLICE_PERM;
    const c = (idx / 2 / N_SLICE_PERM) | 0;
    return (urfToDlfMove[c * 18 + m] * N_SLICE_PERM + slicePermMove[sper * 18 + m]) * 2 + (par ^ PARITY_FLIP[m]);
  });

  T = { twistMove, flipMove, frtoBrMove, urfToDlfMove, urToDfMove, urToUlMove, ubToDfMove, merge, sliceMove, slicePermMove, sliceTwist, sliceFlip, pUrToDf, pUrfToDlf };
  return T;
}

// ---------------------------------------------------------------------------
// The search.
// ---------------------------------------------------------------------------

/**
 * The shortest solution of `cube` found within `nodeBudget` search nodes
 * (counted deterministically, never the clock), or null when none fits in
 * 22 moves (a second pass then allows up to 30). Returns move numbers.
 */
export function solveCube(cube: Cubie, nodeBudget: number): number[] | null {
  const t = initTables();
  const flip0 = flipOf(cube.eo);
  const twist0 = twistOf(cube.co);
  const frtoBr0 = frtoBrOf(cube.ep);
  const slice0 = (frtoBr0 / 24) | 0;
  const urftodlf0 = urfToDlfOf(cube.cp);
  const urtoul0 = urToUlOf(cube.ep);
  const ubtodf0 = ubToDfOf(cube.ep);
  const parity0 = cornerParity(cube.cp);

  const path = new Int8Array(40);
  let best: number[] | null = null;
  let bestLen = 23;
  let nodes = 0;
  let stopped = false;

  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = t.sliceFlip[flip * N_SLICE + slice];
    const b = t.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf: number, urftodlf: number, sper: number, par: number): number => {
    const a = t.pUrToDf[(urtodf * N_SLICE_PERM + sper) * 2 + par];
    const b = t.pUrfToDlf[(urftodlf * N_SLICE_PERM + sper) * 2 + par];
    return a > b ? a : b;
  };

  function phase2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    sper: number,
    par: number,
    last: number,
  ): boolean {
    if (++nodes > nodeBudget) {
      stopped = true;
      return false;
    }
    const d = dist2(urtodf, urftodlf, sper, par);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          t.urToDfMove[urtodf * 18 + m],
          t.urfToDlfMove[urftodlf * 18 + m],
          t.slicePermMove[sper * 18 + m],
          par ^ PARITY_FLIP[m],
          (m / 3) | 0,
        )
      )
        return true;
      if (stopped) return false;
    }
    return false;
  }

  function tryPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let frtoBr = frtoBr0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    let par = parity0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = t.urfToDlfMove[urftodlf * 18 + m];
      frtoBr = t.frtoBrMove[frtoBr * 18 + m];
      urtoul = t.urToUlMove[urtoul * 18 + m];
      ubtodf = t.ubToDfMove[ubtodf * 18 + m];
      par ^= PARITY_FLIP[m];
    }
    const urtodf = t.merge[urtoul * N_UBtoDF + ubtodf];
    if (urtodf < 0) return; // halves disagree: not a real cube state; cannot happen
    const sper = frtoBr % N_SLICE_PERM;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, sper, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, sper, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stopped) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++nodes > nodeBudget) {
      stopped = true;
      return;
    }
    const d = dist1(flip, twist, slice);
    if (togo === 0) {
      // A phase-1 path ending in a phase-2 move is found again with that
      // move counted in phase 2, so it is skipped here to avoid duplicates.
      if (d === 0 && (depth === 0 || MOVES2.indexOf(path[depth - 1]) < 0)) tryPhase2(depth);
      return;
    }
    if (d > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        t.flipMove[flip * 18 + m],
        t.twistMove[twist * 18 + m],
        t.sliceMove[slice * 18 + m],
        (m / 3) | 0,
      );
      if (stopped) return;
    }
  }

  const runPass = (capLen: number): void => {
    bestLen = capLen;
    const d1lb = dist1(flip0, twist0, slice0);
    for (let d1 = d1lb; d1 < bestLen && d1 <= 12 && !stopped; d1++) {
      phase1(0, d1, flip0, twist0, slice0, 6);
    }
  };

  runPass(23);
  if (best === null && !stopped) runPass(31); // no solution within 22: allow up to 30
  lastNodes = nodes;
  lastStopped = stopped;
  return best;
}

/** Nodes spent (and whether the budget stopped it) by the last solveCube call. */
let lastNodes = 0;
let lastStopped = false;
export function lastSolveStats(): { nodes: number; stopped: boolean } {
  return { nodes: lastNodes, stopped: lastStopped };
}

/**
 * The inverse of a cube state (the cubie permutation inverted, orientations
 * negated): solving the inverse and inverting the moves solves the cube.
 * The two-phase search sees a different phase-1 structure there, so the
 * best of the two searches is often shorter than either alone.
 */
export function invertCube(c: Cubie): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let p = 0; p < 8; p++) {
    cp[c.cp[p]] = p;
    co[c.cp[p]] = (3 - c.co[p]) % 3;
  }
  for (let p = 0; p < 12; p++) {
    ep[c.ep[p]] = p;
    eo[c.ep[p]] = c.eo[p];
  }
  return { cp, co, ep, eo };
}

/** Invert a move list: reverse it and invert each move (U <-> U', U2 stays). */
export function invertMoves(moves: number[]): number[] {
  return moves
    .slice()
    .reverse()
    .map((m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2)));
}
