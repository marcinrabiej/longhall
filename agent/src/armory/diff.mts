// Line diff (LCS over lines, no dependencies) and unified hunks. Used for previews (file before -> after), for drift
// and for mapping a manual edit of a generated CLAUDE.md back to the layer it came from.

export type Op = { kind: 'eq' | 'del' | 'ins'; a: number; b: number; line: string };

export const splitLines = (s: string): string[] => {
  if (s === '') return [];
  const lines = s.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** Edit script a -> b. `a` and `b` are the line indexes in the old and new text at that op. */
export function lineDiff(oldText: string, newText: string): Op[] {
  const a = splitLines(oldText), b = splitLines(newText);
  // trim common prefix / suffix to keep the DP table small
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const ops: Op[] = [];
  for (let i = 0; i < pre; i++) ops.push({ kind: 'eq', a: i, b: i, line: a[i] });
  const n = A.length, m = B.length;
  if (n * m > 25_000_000) {
    // too big for LCS - replace the middle block wholesale
    for (let i = 0; i < n; i++) ops.push({ kind: 'del', a: pre + i, b: pre, line: A[i] });
    for (let j = 0; j < m; j++) ops.push({ kind: 'ins', a: pre + n, b: pre + j, line: B[j] });
  } else {
    const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) { ops.push({ kind: 'eq', a: pre + i, b: pre + j, line: A[i] }); i++; j++; }
      else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) { ops.push({ kind: 'del', a: pre + i, b: pre + j, line: A[i] }); i++; }
      else { ops.push({ kind: 'ins', a: pre + i, b: pre + j, line: B[j] }); j++; }
    }
  }
  for (let k = 0; k < suf; k++) ops.push({ kind: 'eq', a: a.length - suf + k, b: b.length - suf + k, line: a[a.length - suf + k] });
  return ops;
}

export interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }

/** Unified hunks (1-based starts like `diff -u`), `context` lines around each change. */
export function hunks(oldText: string, newText: string, context = 3): Hunk[] {
  const ops = lineDiff(oldText, newText);
  const out: Hunk[] = [];
  const changed = ops.map(o => o.kind !== 'eq');
  let i = 0;
  while (i < ops.length) {
    if (!changed[i]) { i++; continue; }
    let start = Math.max(0, i - context);
    let end = i;
    // extend while changes are within 2*context of each other
    while (true) {
      let j = end;
      while (j < ops.length && changed[j]) j++;
      let k = j;
      while (k < ops.length && !changed[k] && k - j < 2 * context) k++;
      if (k < ops.length && changed[k] && k - j < 2 * context) { end = k; continue; }
      end = Math.min(ops.length, j + context);
      break;
    }
    const slice = ops.slice(start, end);
    const first = slice[0];
    out.push({
      oldStart: first.a + 1, newStart: first.b + 1,
      oldLines: slice.filter(o => o.kind !== 'ins').length, newLines: slice.filter(o => o.kind !== 'del').length,
      lines: slice.map(o => (o.kind === 'eq' ? ' ' : o.kind === 'del' ? '-' : '+') + o.line),
    });
    i = end;
  }
  return out;
}

/** `diff -u` style text, empty string when the texts are equal. */
export function unifiedDiff(oldText: string, newText: string, oldName = 'current', newName = 'new', context = 3): string {
  const hs = hunks(oldText, newText, context);
  if (!hs.length) return '';
  const head = `--- ${oldName}\n+++ ${newName}\n`;
  return head + hs.map(h => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}\n`).join('');
}

export function diffStats(oldText: string, newText: string): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const o of lineDiff(oldText, newText)) { if (o.kind === 'ins') added++; else if (o.kind === 'del') removed++; }
  return { added, removed };
}
