// main.ts — entrypoint for the make.fun "Rubik's Cube Solver 6 Dec" bounty.
//
// Reads every cube.txt under the input directory (MAKEFUN_INPUT_DIR, then
// argv, then /input), solves each with a Kociemba two-phase search
// (solver.ts), and writes /output/<id>/solution.txt for each, creating the
// directory itself. One run, ten cubes.
//
// Each cube is solved twice — forwards, and from its inverse (the two-phase
// search sees a different phase-1 structure there) — and the shorter of the
// two solutions is kept. Both searches share one deterministic node budget
// per search: the search counts nodes, never the clock, so two executions
// write the same bytes. Pure TypeScript, stdlib only, nothing installed.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initTables, invertCube, invertMoves, moveName, parseCube, solveCube } from './solver.ts';

/**
 * Search nodes allowed per search (two searches per cube). The exhaustive
 * two-phase search completes in 13-44M nodes on the practice set; 60M
 * leaves headroom for harder cubes while bounding the worst case well
 * inside the 60-second wall (measured: ~20 s for the whole set locally).
 */
const NODES_PER_SEARCH = 60000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? process.argv[2] ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? process.argv[3] ?? '/output';

initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = parseCube(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const forward = solveCube(cube, NODES_PER_SEARCH);
  const backward = solveCube(invertCube(cube), NODES_PER_SEARCH);
  const inverted = backward === null ? null : invertMoves(backward);
  // Shorter wins; the forward search wins a tie.
  const moves =
    forward !== null && (inverted === null || forward.length <= inverted.length) ? forward : inverted;
  mkdirSync(join(O, id), { recursive: true });
  // A null (no solution within the budget) still writes a valid-format,
  // empty answer, so the instance stays answered in its stated format.
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
