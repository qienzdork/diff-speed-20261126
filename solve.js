// Fast drop-in for makefun-diff 1.0.0: run({ old, new }) returns make.fun's own
// patch of the two texts, as one JSON string.
//
// Written from the RULES.txt specification alone:
//   - A text is cut into lines after every \n (a \r is part of its line); a last
//     line with no \n is a line too. Two lines are equal only when they are the
//     same code units, newline or its absence included.
//   - The common prefix of lines is kept, then the common suffix of the lines
//     left. Between them, Myers's greedy search from the first lines: on each
//     diagonal the path reaching furthest into the old text wins; when a deletion
//     and an insertion reach the same point, the deletion's; no move ever passes
//     either text's end; no edge diagonal is pruned; every run of lines equal in
//     both is followed as far as it goes. The first path to reach both ends is
//     the script.
//   - The patch: a line `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`,
//     then each hunk's line `@ os ol ns nl` (os one more than the old lines before
//     the hunk, ol the old lines it covers, ns and nl the same in the new text)
//     and one line per line it covers: `= ` if kept, `- ` if deleted, `+ ` if
//     inserted. Each run of changes lists its deletions before its insertions and
//     shows up to 3 kept lines before and after it; two runs at most 6 kept lines
//     apart share a hunk. A line that ends its text with no newline is written
//     with one and followed by a line `%`. Identical texts are the header alone.
//
// Speed: lines are hashed to small integers once (one fresh Map per case, so no
// case ever sees another's state), the search runs on Int32Arrays, the V trace is
// kept as one Int32Array snapshot per step for the backtrack, and the patch is
// built as string pieces joined once. No per-line objects anywhere on the hot path.

const OP_KEEP = 0;
const OP_DEL = 1;
const OP_INS = 2;

/** Cut a text into lines, each keeping its trailing \n; a last line without one is a line too. */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/**
 * Myers's greedy search over the middle region A[0..N), B[0..M), returning the
 * edit script as a forward array of OP_KEEP / OP_DEL / OP_INS.
 *
 * Forward pass: V[k] is the furthest x reached on diagonal k after d steps
 * (x - y = k), kept in place in one Int32Array; a snapshot of the diagonals of
 * each step is kept for the backtrack. A move that would pass either text's end
 * is not a move: a deletion needs its diagonal's furthest x still below N, an
 * insertion needs its diagonal's furthest y still below M; a diagonal neither
 * move can reach is marked -1 (unreachable). The deletion wins a tie.
 * Backtrack: from (N, M) at d = D, the predecessor diagonal is re-derived from
 * the snapshot of step d - 1 with the same rule, the snake between the edit
 * step and the current point is all keeps, and the edit itself is the line the
 * predecessor diagonal's furthest point deletes or inserts.
 */
function myersOps(A, B) {
  const N = A.length;
  const M = B.length;
  if (N === 0) return new Array(M).fill(OP_INS);
  if (M === 0) return new Array(N).fill(OP_DEL);

  const maxD = N + M;
  const off = maxD + 1;
  const V = new Int32Array(2 * maxD + 3).fill(-1);
  V[off + 1] = 0; // the virtual start: diagonal 1 at (0, -1), so step 0 begins at (0, 0)
  const trace = [];
  let D = -1;

  outer: for (let d = 0; d <= maxD; d++) {
    // Diagonal k = -d: only an insertion can reach it, from k + 1.
    let k = -d;
    // next is V[k + 1] for this k, and V[(k + 2) - 1] for the next diagonal:
    // the insertion candidate of one diagonal is the deletion candidate of the
    // one two over, so it is carried instead of re-read.
    let next = V[off + k + 1];
    let x = next;
    if (x >= 0 && x < M + k + 1) {
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      V[off + k] = x;
      if (x === N && y === M) { D = d; break outer; }
    } else {
      V[off + k] = -1;
    }
    for (k = -d + 2; k <= d; k += 2) {
      const idx = off + k;
      const delPrev = next;
      let insX;
      if (k === d) insX = -1; // the edge diagonal has no insertion candidate
      else insX = V[idx + 1];
      next = insX;
      const delOk = delPrev >= 0 && delPrev < N;
      const insOk = insX >= 0 && insX < M + k + 1;
      if (delOk && insOk) x = delPrev + 1 >= insX ? delPrev + 1 : insX;
      else if (delOk) x = delPrev + 1;
      else if (insOk) x = insX;
      else { V[idx] = -1; continue; }
      let y = x - k;
      // Follow every run of lines equal in both as far as it goes.
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      V[idx] = x;
      if (x === N && y === M) { D = d; break outer; }
    }
    trace[d] = V.slice(off - d, off + d + 1);
  }

  // Backtrack, emitting the script in reverse.
  const rev = [];
  let x = N;
  let y = M;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const Vp = trace[d - 1];
    const base = d - 1; // diagonal j lives at Vp[j + base]
    const delPrev = Vp[k - 1 + base];
    const insX = Vp[k + 1 + base];
    let prevK;
    let prevX;
    if (k === -d) {
      prevK = k + 1;
      prevX = insX;
    } else if (k === d) {
      prevK = k - 1;
      prevX = delPrev;
    } else {
      const delOk = delPrev >= 0 && delPrev < N;
      const insOk = insX >= 0 && insX < M + k + 1;
      if (delOk && insOk) {
        if (delPrev + 1 >= insX) { prevK = k - 1; prevX = delPrev; }
        else { prevK = k + 1; prevX = insX; }
      } else if (delOk) { prevK = k - 1; prevX = delPrev; }
      else if (insOk) { prevK = k + 1; prevX = insX; }
      else throw new Error('diff backtrack: no predecessor diagonal');
    }
    const prevY = prevX - prevK;
    if (prevK === k - 1) {
      // Deletion of A[prevX]; the snake after it keeps A[prevX + 1 .. x - 1].
      for (let i = x - 1; i > prevX; i--) rev.push(OP_KEEP);
      rev.push(OP_DEL);
    } else {
      // Insertion of B[prevY]; the snake after it keeps A[prevX .. x - 1].
      for (let i = x - 1; i >= prevX; i--) rev.push(OP_KEEP);
      rev.push(OP_INS);
    }
    x = prevX;
    y = prevY;
  }
  // The step-0 snake from (0, 0) to (x, y): all keeps.
  for (let i = x - 1; i >= 0; i--) rev.push(OP_KEEP);
  rev.reverse();
  return rev;
}

/** One patch line: prefix, the line, and a `%` line after it when the line ends its text with no newline. */
function emitLine(out, prefix, line) {
  out.push(prefix, line);
  if (line.charCodeAt(line.length - 1) !== 10) out.push('\n%\n');
}

/** Format the patch for the whole texts from the forward op array. */
function formatPatch(oldLines, newLines, ops) {
  const n = oldLines.length;
  const m = newLines.length;

  // Pass 1: change runs. A run is a maximal run of non-keep ops; gapBefore is
  // the kept lines since the previous run (or the start), gapAfter the kept
  // lines until the next run (or the end).
  const runs = [];
  let oi = 0;
  let ni = 0;
  let gap = 0;
  let i = 0;
  const L = ops.length;
  while (i < L) {
    if (ops[i] === OP_KEEP) { oi++; ni++; gap++; i++; continue; }
    const run = { opStart: i, oldStart: oi, newStart: ni, gapBefore: gap, dels: 0, inss: 0 };
    while (i < L && ops[i] !== OP_KEEP) {
      if (ops[i] === OP_DEL) { run.dels++; oi++; }
      else { run.inss++; ni++; }
      i++;
    }
    run.opEnd = i;
    run.oldEnd = oi;
    run.newEnd = ni;
    runs.push(run);
    gap = 0;
  }
  for (let r = 0; r < runs.length; r++) {
    runs[r].gapAfter = r + 1 < runs.length ? runs[r + 1].gapBefore : L - runs[r].opEnd;
  }

  // Group runs into hunks: two runs at most 6 kept lines apart share a hunk.
  const hunks = [];
  let totalDel = 0;
  let totalIns = 0;
  for (const r of runs) { totalDel += r.dels; totalIns += r.inss; }
  for (const r of runs) {
    if (hunks.length === 0 || r.gapBefore > 6) {
      hunks.push({ runs: [r], dels: r.dels, inss: r.inss });
    } else {
      const h = hunks[hunks.length - 1];
      h.runs.push(r);
      h.dels += r.dels;
      h.inss += r.inss;
    }
  }

  const out = [];
  out.push(`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${totalDel} inserted=${totalIns}\n`);
  for (const h of hunks) {
    const first = h.runs[0];
    const last = h.runs[h.runs.length - 1];
    const lead = Math.min(3, first.gapBefore);
    const trail = Math.min(3, last.gapAfter);
    const opStart = first.opStart - lead;
    const opEnd = last.opEnd + trail;
    const oldStart = first.oldStart - lead;
    const oldEnd = last.oldEnd + trail;
    const newStart = first.newStart - lead;
    const newEnd = last.newEnd + trail;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let o = oldStart;
    let w = newStart;
    let op = opStart;
    for (const r of h.runs) {
      while (op < r.opStart) { emitLine(out, '=', oldLines[o]); o++; w++; op++; }
      for (let j = 0; j < r.dels; j++) { emitLine(out, '-', oldLines[o]); o++; op++; }
      for (let j = 0; j < r.inss; j++) { emitLine(out, '+', newLines[w]); w++; op++; }
    }
    while (op < opEnd) { emitLine(out, '=', oldLines[o]); o++; w++; op++; }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const n = oldLines.length;
  const m = newLines.length;

  // Hash every line to a small integer id (one fresh Map per case).
  const map = new Map();
  let nextId = 0;
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = oldLines[i];
    let id = map.get(s);
    if (id === undefined) { id = nextId++; map.set(s, id); }
    a[i] = id;
  }
  const b = new Int32Array(m);
  for (let j = 0; j < m; j++) {
    const s = newLines[j];
    let id = map.get(s);
    if (id === undefined) { id = nextId++; map.set(s, id); }
    b[j] = id;
  }

  // Common prefix, then common suffix of the lines left.
  let p = 0;
  while (p < n && p < m && a[p] === b[p]) p++;
  let en = n;
  let em = m;
  while (en > p && em > p && a[en - 1] === b[em - 1]) { en--; em--; }

  const mid = myersOps(a.subarray(p, en), b.subarray(p, em));

  // Full forward script: prefix keeps, middle script, suffix keeps.
  const ops = new Int8Array(p + mid.length + (n - en));
  ops.set(mid, p);
  return formatPatch(oldLines, newLines, ops);
}
