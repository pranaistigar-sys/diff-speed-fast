// diff-speed-fast: a fast drop-in for makefun-diff 1.0.0.
//
// Same answers, less work. The reference spends its time building a linked
// list of path objects for every step of Myers's search; this module runs
// the same greedy search over plain integer arrays instead: one V array per
// edit depth, each diagonal holding only the furthest old-line count it
// reaches, with the deletion-before-insertion tie-break and the
// never-past-the-end guards the reference states in its header. The edit
// script is recovered by walking those arrays back from the end, which
// retraces exactly the path the forward search kept. Lines are interned to
// small integers once, so the snakes compare integers, and a line's missing
// final newline is folded into its id so equality stays one comparison.

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * The edit script of a[aLo..aHi) into b[bLo..bHi) as runs
 * [{ kind, count }], in order: the common prefix and suffix are already
 * stripped by the caller, so this is Myers's greedy search on the middle.
 */
function script(a, aLo, aHi, b, bLo, bHi) {
  const N = aHi - aLo;
  const M = bHi - bLo;

  // Forward search. vs[d] covers diagonals -d..d in steps of 2 at index
  // k + d, holding the old-line count reached there plus one, or 0 where
  // no path of d edits reaches (so a fresh array needs no fill: only even
  // indices are ever read or written). A deletion is a candidate only
  // while an old line is left to delete (x < N); an insertion only while
  // a new line is left to insert (y < M); the deletion wins when both
  // reach the same point. Only diagonal N - M can reach the end, so the
  // search checks that one slot after each depth instead of every step.
  // A snake reads past the end as undefined, which never equals a line
  // id, so it needs only the old-side bound.
  const av = a.subarray(aLo, aHi);
  const bv = b.subarray(bLo, bHi);
  const kend = N - M;
  const vs = [];
  let v = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < N && av[x] === bv[y]) {
    x++;
    y++;
  }
  v[0] = x + 1;
  vs.push(v);
  let D = 0;
  if (x < N || y < M) {
    const maxD = N + M;
    for (let d = 1; d <= maxD; d++) {
      const cur = new Int32Array(2 * d + 1);
      const prev = vs[d - 1];
      // Left edge k = -d: only the insertion from diagonal -d + 1.
      const sP0 = prev[0];
      if (sP0 !== 0) {
        const pv = sP0 - 1;
        if (pv + d - 1 < M) {
          let xx = pv;
          let yy = xx + d;
          while (xx < N && av[xx] === bv[yy]) {
            xx++;
            yy++;
          }
          cur[0] = xx + 1;
        }
      }
      // Interior diagonals; j = k + d runs 2..2d - 2, reading prev[j - 2]
      // and prev[j], with k running alongside it.
      let k = 2 - d;
      for (let j = 2; j <= 2 * d - 2; j += 2, k += 2) {
        let del = -1;
        let ins = -1;
        const sM = prev[j - 2];
        if (sM !== 0) {
          const pv = sM - 1;
          if (pv < N) del = sM;
        }
        const sP = prev[j];
        if (sP !== 0) {
          const pv = sP - 1;
          if (pv - (k + 1) < M) ins = pv;
        }
        if (del < 0 && ins < 0) continue;
        let xx = del >= ins ? del : ins;
        let yy = xx - k;
        while (xx < N && av[xx] === bv[yy]) {
          xx++;
          yy++;
        }
        cur[j] = xx + 1;
      }
      // Right edge k = d: only the deletion from diagonal d - 1.
      const sM = prev[2 * d - 2];
      if (sM !== 0) {
        const pv = sM - 1;
        if (pv < N) {
          let xx = pv + 1;
          let yy = xx - d;
          while (xx < N && av[xx] === bv[yy]) {
            xx++;
            yy++;
          }
          cur[2 * d] = xx + 1;
        }
      }
      vs.push(cur);
      if (cur[kend + d] === N + 1) {
        D = d;
        break;
      }
    }
    if (D === 0) throw new Error('diff-speed-fast: the search ended without reaching both ends');
  }

  // Walk back from (N, M), undoing one edit per depth and the snake
  // before it. Recomputing the move from vs[d - 1] with the same guards
  // and tie-break gives the predecessor the forward search kept.
  const ops = [];
  let cx = N;
  let cy = M;
  for (let d = D; d >= 1; d--) {
    const k = cx - cy;
    const prev = vs[d - 1];
    const plen = prev.length;
    let del = -1;
    let ins = -1;
    const iM = k - 1 + d - 1;
    if (iM >= 0 && iM < plen) {
      const sM = prev[iM];
      if (sM !== 0) {
        const pv = sM - 1;
        if (pv < N) del = sM;
      }
    }
    const iP = k + 1 + d - 1;
    if (iP >= 0 && iP < plen) {
      const sP = prev[iP];
      if (sP !== 0) {
        const pv = sP - 1;
        if (pv - (k + 1) < M) ins = pv;
      }
    }
    if (del < 0 && ins < 0) throw new Error('diff-speed-fast: backtrack lost the path');
    const isDel = del >= ins;
    const px = isDel ? del : ins;
    const py = px - k;
    for (let i = cx - px; i > 0; i--) ops.push(KEEP);
    ops.push(isDel ? DELETE : INSERT);
    if (isDel) {
      cx = px - 1;
      cy = py;
    } else {
      cx = px;
      cy = py - 1;
    }
  }
  for (let i = cx; i > 0; i--) ops.push(KEEP);

  const mid = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const kind = ops[i];
    const last = mid[mid.length - 1];
    if (last !== undefined && last.kind === kind) last.count++;
    else mid.push({ kind, count: 1 });
  }
  return mid;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function lineOut(op, parts, i, bare, count) {
  const s = parts[i];
  return i === count - 1 && bare ? `${op}${s}\n%\n` : `${op}${s}\n`;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Lines, interned. Split once, give every distinct line content a small
  // integer, and share the table between the two texts so one comparison
  // decides equality. The last line of a text that ends without a newline
  // is a different line from the same content with one: its id is negated,
  // which keeps it distinct from every terminated line and equal to the
  // other text's bare last line with the same content.
  const aParts = oldText.split('\n');
  const bParts = newText.split('\n');
  let n = aParts.length;
  if (aParts[n - 1] === '') n--;
  let m = bParts.length;
  if (bParts[m - 1] === '') m--;
  const aBare = n > 0 && aParts[aParts.length - 1] !== '';
  const bBare = m > 0 && bParts[bParts.length - 1] !== '';
  const table = new Map();
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = aParts[i];
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    a[i] = id;
  }
  const b = new Int32Array(m);
  for (let j = 0; j < m; j++) {
    const s = bParts[j];
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    b[j] = id;
  }
  if (aBare) a[n - 1] = -1 - a[n - 1];
  if (bBare) b[m - 1] = -1 - b[m - 1];

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const mid = script(a, prefix, n - suffix, b, prefix, m - suffix);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(lineOut('=', aParts, at, aBare, n));
      for (let i = 0; i < c.dels; i++) out.push(lineOut('-', aParts, c.o + i, aBare, n));
      for (let i = 0; i < c.ins; i++) out.push(lineOut('+', bParts, c.p + i, bBare, m));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(lineOut('=', aParts, at, aBare, n));
  }
  return out.join('');
}
