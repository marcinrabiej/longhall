import { useMemo } from 'react';
import { structuredPatch } from 'diff';

/**
 * Diff of an old -> new change (Edit) as unified hunks with 3 lines of context. moves (0.17.0, armory files): a non-blank
 * line that is both removed and added somewhere else only moved - it is shown neutral (↕) and counted apart, so a
 * reordered file does not look like lost rules.
 */
export function Diff({ oldText, newText, path, moves = false }: { oldText: string; newText: string; path?: string; moves?: boolean }) {
  const hunks = useMemo(() => structuredPatch(path || 'a', path || 'b', oldText, newText, '', '', { context: 3 }).hunks, [oldText, newText, path]);
  const moved = useMemo(() => {
    if (!moves) return null;
    const del = new Map<string, number>(), add = new Map<string, number>();
    for (const h of hunks) for (const l of h.lines) {
      const t = l.slice(1).trim(); if (!t) continue;
      if (l[0] === '-') del.set(t, (del.get(t) || 0) + 1); else if (l[0] === '+') add.set(t, (add.get(t) || 0) + 1);
    }
    return new Set([...del.keys()].filter(t => add.has(t)));
  }, [hunks, moves]);
  if (!hunks.length) return <div className="muted">(no changes)</div>;
  const isMoved = (l: string) => !!moved && (l[0] === '+' || l[0] === '-') && moved.has(l.slice(1).trim());
  let mv = 0, real = 0;
  if (moved) for (const h of hunks) for (const l of h.lines) if ((l[0] === '+' || l[0] === '-') && l.slice(1).trim()) { if (isMoved(l)) mv++; else real++; }
  return (
    <div className="diff">
      {moved && mv > 0 && <div className="ln diff-note"><span className="g">↕</span><span>{mv / 2 | 0} line{(mv / 2 | 0) === 1 ? '' : 's'} only moved to another place (grey, ↕); {real} line{real === 1 ? '' : 's'} really added or removed (green, red).</span></div>}
      {hunks.map((h, i) => (
        <div key={i}>
          {hunks.length > 1 && <div className="ln hunk"><span className="g">@</span>{`lines ${h.oldStart}-${h.oldStart + h.oldLines - 1}`}</div>}
          {h.lines.filter(l => !l.startsWith('\\')).map((l, j) => {
            const m = isMoved(l);
            return <div key={j} className={`ln ${m ? 'mv' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}`} title={m ? (l[0] === '-' ? 'moved from here' : 'moved here') : undefined}><span className="g">{l[0] === ' ' ? '' : m ? (l[0] === '-' ? '↑' : '↓') : l[0]}</span><span>{l.slice(1) || ' '}</span></div>;
          })}
        </div>
      ))}
    </div>
  );
}

/** New file content (Write): added lines only, cut to maxLines. */
export function AddedText({ text, maxLines = 60 }: { text: string; maxLines?: number }) {
  const lines = text.split('\n');
  const shown = lines.slice(0, maxLines);
  return (
    <div className="diff">
      {shown.map((l, i) => <div key={i} className="ln add"><span className="g">+</span><span>{l || ' '}</span></div>)}
      {lines.length > maxLines && <div className="ln"><span className="g" /> <span className="muted">… {lines.length - maxLines} more lines</span></div>}
    </div>
  );
}

/** A unified diff given as text (Codex apply_patch): lines colored by their first character. */
export function UnifiedDiff({ text }: { text: string }) {
  return (
    <div className="diff">
      {text.split('\n').filter(l => !l.startsWith('---') && !l.startsWith('+++') && !l.startsWith('\\')).map((l, i) => (
        <div key={i} className={`ln ${l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}`}><span className="g">{l.startsWith('@@') ? '@' : l[0] === '+' || l[0] === '-' ? l[0] : ''}</span><span>{(l.startsWith('@@') ? l : l.slice(1)) || ' '}</span></div>
      ))}
    </div>
  );
}
