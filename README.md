# rubiks-cube-solver-01-run-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rofiq-san/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rofiq-san/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase Rubik's Cube solver, built for make.fun's [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) bounty ($150 in USDC, 50 paid places). Given ten scrambled cubes it answers each with a short move string in the half-turn metric.

## How it works

`main.ts` (Node 22, standard library only, no network) reads every `cube.txt` under the input directory (`MAKEFUN_INPUT_DIR`, then argv, then `/input`) and writes `/output/<id>/solution.txt` for each. `solver.ts` holds the solver, written from scratch:

- **Coordinates** — corner/edge orientation plus the slice and permutation coordinates of Kociemba's two-phase algorithm, encoded as combinadic ranks and Lehmer codes.
- **Pruning tables** — generated at runtime by breadth-first search (nothing big is shipped, so the repository stays far under the 1 MiB cap): orientation+slice tables for phase 1, permutation+slice+parity tables for phase 2.
- **Search** — iterative deepening: phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>`, phase 2 solves inside it. Every phase-1 solution is tried, and the shortest total found is kept. Each cube is solved twice — forwards, and from its inverse (a different phase-1 structure) — and the shorter solution wins.
- **Determinism** — the search counts nodes, never the clock, under a fixed node budget per search, so two executions write the same bytes.

## Run it

```sh
node main.ts
```

## Local results (practice set)

| | This entry | House baseline (two-phase 1.0.0) |
| --- | --- | --- |
| Score | **702,992** | 585,405 |
| Moves | 19, 20, 20, 20, 19, 20, 20, 18, 19, 16 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 22 |
| Runtime | ~20 s for the whole set | ~2 s |

Every practice cube is solved and verified against the kit's checker.
