// 0.27.5: React hooks must never come after an early return of a component: the number of hooks then changes between
// renders and the panel crashes (React error #300). 0.14.3 had it in the Composer; 0.27.4 again (the Stop background
// button's useStore / useState below the read-only return: closing a session crashed the panel).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** the body of `export function <name>(` up to the next top-level `}` */
function body(src: string, name: string): string[] {
  const lines = src.split('\n');
  const start = lines.findIndex(l => l.startsWith(`export function ${name}(`));
  assert.ok(start >= 0, `${name} not found`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return lines.slice(start + 1, end);
}

/** hooks called at the component's top level (two-space indent) after its first top-level early return */
function hooksAfterReturn(lines: string[]): string[] {
  const inline = lines.findIndex(l => /^ {2}if \(/.test(l) && /\breturn\b/.test(l));
  const block = lines.findIndex((l, i) => /^ {2}if \(.*\) \{$/.test(l) && /^ {4}return\b/.test(lines[i + 1] || ''));
  const at = [inline, block].filter(i => i >= 0).sort((a, b) => a - b)[0] ?? -1;
  if (at < 0) return [];
  return lines.slice(at + 1).filter(l => /^ {2}(?:const|let) .*\buse[A-Z]\w*\(/.test(l) || /^ {2}use[A-Z]\w*\(/.test(l)).map(l => l.trim());
}

test('Composer: no hook after an early return (closing a session must not crash the panel)', () => {
  const src = readFileSync(new URL('../src/components/Composer.tsx', import.meta.url), 'utf8');
  assert.deepEqual(hooksAfterReturn(body(src, 'Composer')), []);
});

test('hooksAfterReturn finds a hook below an early return', () => {
  const lines = ['  const [a] = useState(1);', '  if (!session.writable) {', '    return <div />;', '  }', '  const f = useStore(s => s.x);'];
  assert.deepEqual(hooksAfterReturn(lines), ['const f = useStore(s => s.x);']);
  assert.deepEqual(hooksAfterReturn(['  const [a] = useState(1);', '  if (codex) return <C />;', '  const x = a + 1;']), []);
});
