// 0.16.30: names of roles (and later of Longhall functions such as the night shift or the limit budget) per the user's
// "Names" setting (Settings > Display; GET /api/settings/display, the same on the panel, the PWA and Android):
// - norse (default): the persona with the function - "Sindri · Builder", "Jarl · Chief of Staff"; where space is
//   short the persona alone, with the full name as the hint (tooltip / long-press);
// - english: the function only - "Builder", "Chief of Staff".
// The function never disappears. A role without a persona shows as before. Role ids and the `jarl` alias never change.
// Pure functions (no React, no API) - shared by the panel and the mobile UI and tested in web/test/naming.test.ts.

export type NameStyle = 'norse' | 'english';
export const NAME_STYLES: { id: NameStyle; label: string; hint: string }[] = [
  { id: 'norse', label: 'Norse', hint: 'The character with the function: "Sindri · Builder", "Jarl · Chief of Staff". Where space is short, the character only, with the full name in the tooltip.' },
  { id: 'english', label: 'English', hint: 'The function only: "Builder", "Chief of Staff".' },
];
export const nameStyleOf = (v: unknown): NameStyle => (v === 'english' ? 'english' : 'norse');

/** Something with a name: a role (id = role id) or a Longhall function (id = its key). */
export interface Named {
  id: string;
  /** character name, e.g. "Sindri" (longhall.json "persona") */
  persona?: string | null;
  /** the function, e.g. "Builder" (longhall.json "title") */
  title?: string | null;
  /** what was shown before personas when there is no title (e.g. the plugin displayName in pickers); default: id */
  fallback?: string | null;
}

/** text = what to show, hint = the full name for a tooltip when text is shortened (null when nothing is hidden). */
export interface NameView { text: string; hint: string | null }

/**
 * The name of a role or function in the given style. `compact` = where space is short: in norse style the persona
 * alone, with the full name as the hint.
 */
export function nameOf(n: Named, style: NameStyle, compact = false): NameView {
  const fn = n.title || n.fallback || n.id;
  if (!n.persona || style === 'english') return { text: fn, hint: null };
  const full = `${n.persona} · ${fn}`;
  return compact ? { text: n.persona, hint: full } : { text: full, hint: null };
}

/** A session's role (tree node fields role, rolePersona, roleTitle); '' without a role. */
export function sessionRoleName(s: { role: string | null; rolePersona?: string | null; roleTitle?: string | null }, style: NameStyle, compact = false): NameView {
  return s.role ? nameOf({ id: s.role, persona: s.rolePersona, title: s.roleTitle }, style, compact) : { text: '', hint: null };
}
