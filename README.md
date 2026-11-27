[![Competition](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/qienzdork/diff-speed-20261126/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/qienzdork/diff-speed-20261126/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126)

# diff-speed-20261126

A faster drop-in for makefun-diff 1.0.0: `solve.js` returns make.fun's own patch
of `{ old, new }` for every case, byte-identical to the reference, and `main.ts`
answers every case in `/input/cases.json`, writing `/output/answers.json`.

How it is faster: the reference walks the edit graph comparing line strings and
tracking paths as objects. This entry hashes every line to a small integer once
(one fresh Map per case), then runs its own Myers greedy search on `Int32Array`s
— typed-array V-arrays, one snapshot per step for the backtrack, deletion
winning a tie, no move past either text's end, every equal run followed to its
end — and formats the patch from a flat op array, building the output as string
pieces joined once. No per-line objects anywhere on the hot path.
