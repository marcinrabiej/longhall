// Markdown source fixes before rendering (0.14.1).
/**
 * CommonMark lets only a list starting at 1 interrupt a paragraph, so "Ranking:\n2. a\n3. b" became one long
 * paragraph (the terminal shows it as a list). A blank line is inserted before a numbered item that directly follows a
 * text line; code fences are left alone.
 */
export function fixNumberedLists(text: string): string {
  if (!/\n\s{0,3}\d{1,4}[.)]\s/.test(text)) return text;
  const out: string[] = [];
  let fence = false;
  let prevItem = false;
  for (const line of text.split('\n')) {
    if (/^\s{0,3}(```|~~~)/.test(line)) { fence = !fence; out.push(line); prevItem = false; continue; }
    const item = !fence && /^\s{0,3}\d{1,4}[.)]\s/.test(line);
    const prev = out.length ? out[out.length - 1] : '';
    if (item && !prevItem && prev.trim() && !/^\s*([-*+]|\d{1,4}[.)])\s/.test(prev) && !/^\s{4,}/.test(prev)) out.push('');
    out.push(line);
    if (!fence) prevItem = item || (prevItem && /^\s{2,}\S/.test(line));
  }
  return out.join('\n');
}

/**
 * 0.15.8: a one-line code block "! <command>" is what Claude asks the user to type in the terminal (shell mode). A Run
 * button next to it sends the line to the session through the normal send path - Claude Code enters shell mode on the
 * leading "!" and runs the command in the session's directory, exactly as typed by hand. Claude Code sessions only,
 * idle, after a confirmation showing the command (these are usually commands the agent was not allowed to run itself).
 */
export function shellCommand(code: string): string | null {
  const t = code.trim();
  if (!t.startsWith('!') || t.includes('\n')) return null;
  return t.slice(1).trim() ? t : null;
}
