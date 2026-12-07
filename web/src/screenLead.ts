// 0.16.3: Claude's text before a question or a permission request, read by the agent from the terminal screen
// (Claude Code writes that turn to the transcript only after the answer). The conversation shows it as a regular
// assistant message above the card; once the transcript has the same text, the screen copy is not shown again.

/** Letters and digits only (the screen shows rendered markdown: no **, #, backticks; wrapping and spacing differ). */
export function leadKey(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Whether `lead` already appears in assistant texts of the transcript (the start of it, normalized). */
export function leadInTranscript(lead: string, texts: string[]): boolean {
  const k = leadKey(lead).slice(0, 120);
  if (k.length < 8) return true; // nothing worth showing
  return texts.some(t => leadKey(t).includes(k));
}

const BOX_BORDER = /^\s*[┌├└╭╰┏┣┗╔╠╚][─━═┬┼┴┳╋┻╦╬╩┐┤┘╮╯┓┫┛╗╣╝\s]*$/;
const BOX_ROW = /^\s*[│┃║]/;
/** the rest of a border line that the terminal wrapped onto the next line */
const BOX_CONT = /^\s*[─━═┬┼┴┳╋┻╦╬╩┐┤┘╮╯┓┫┛╗╣╝]+\s*$/;
const BOX_SPLIT = /[│┃║]/;

/**
 * 0.23.5: the TUI draws a markdown table with box-drawing characters (┌─┬─┐, │ cell │, ├─┼─┤). Shown as text those
 * lines wrap and the table falls apart, so a drawn table is turned back into a markdown table: border lines separate
 * the rows, the lines of one row are joined cell by cell (a cell wrapped by the terminal), the first row is the header.
 * A block that does not parse as a table (uneven columns, a single cell) is kept as it was drawn, in a code block, so
 * its alignment survives.
 */
export function boxTablesToMarkdown(text: string): string {
  if (!/[┌╭┏╔]/.test(text)) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!(BOX_BORDER.test(lines[i]) && /[┌╭┏╔]/.test(lines[i]))) { out.push(lines[i]); continue; }
    let j = i;
    while (j < lines.length && (BOX_BORDER.test(lines[j]) || BOX_ROW.test(lines[j]) || BOX_CONT.test(lines[j]))) j++;
    const block = lines.slice(i, j);
    const rows: string[][] = [];
    let cur: string[] | null = null;
    let ok = true;
    for (const l of block) {
      if (BOX_BORDER.test(l) || BOX_CONT.test(l)) { if (cur) rows.push(cur); cur = null; continue; }
      const cells = l.trim().split(BOX_SPLIT).slice(1, -1).map(c => c.trim());
      if (!cells.length) { ok = false; break; }
      if (!cur) cur = cells;
      else if (cur.length === cells.length) cur = cur.map((c, k) => [c, cells[k]].filter(Boolean).join(' '));
      else { ok = false; break; }
    }
    if (cur) rows.push(cur);
    const cols = rows[0]?.length ?? 0;
    if (!ok || rows.length < 2 || cols < 2 || rows.some(r => r.length !== cols)) {
      out.push('```', ...block.map(l => l.replace(/\s+$/, '')), '```');
    } else {
      const esc = (c: string) => c.replace(/\|/g, '\\|');
      const row = (r: string[]) => `| ${r.map(esc).join(' | ')} |`;
      if (out.length && out[out.length - 1].trim()) out.push('');
      out.push(row(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row), '');
    }
    i = j - 1;
  }
  return out.join('\n');
}

/**
 * Screen text -> markdown: the TUI shows a markdown list as "- x" / "1. x" already; keep single line breaks.
 * 0.23.5: tables drawn by the TUI become markdown tables again.
 */
export function leadMarkdown(lead: string): string {
  return boxTablesToMarkdown(lead).replace(/\n{3,}/g, '\n\n').trim();
}
