// 0.23.9: the recorded answer of a question form (one string per question; several picked options are joined with
// ", ") split back into the picked options and the typed text, so the answered form can be shown as it was sent.
// 0.23.26: Claude Code records a picked label with every comma followed by one space ("~2,7 GB" comes back as
// "~2, 7 GB"), so labels and the answer are compared with commas normalized to ", ".
const commas = (s: string) => s.replace(/\s*,\s*/g, ', ').trim();

export function askedAnswer(q: { options: { label: string }[]; multiSelect?: boolean }, answer: string | undefined): { picked: string[]; other: string } {
  const a = typeof answer === 'string' ? commas(answer) : '';
  if (!a) return { picked: [], other: '' };
  const original = new Map<string, string>();
  for (const o of q.options) if (!original.has(commas(o.label))) original.set(commas(o.label), o.label);
  const labels = [...original.keys()];
  const back = (picked: string[]) => labels.filter(l => picked.includes(l)).map(l => original.get(l)!);
  if (labels.includes(a)) return { picked: back([a]), other: '' };
  // longest labels first: a label may itself contain ", " or be the start of another one
  let rest = a;
  const picked: string[] = [];
  for (const label of [...labels].sort((x, y) => y.length - x.length)) {
    if (!label) continue;
    const parts = rest.split(', ');
    const n = label.split(', ').length;
    for (let i = 0; i + n <= parts.length; i++) {
      if (parts.slice(i, i + n).join(', ') !== label) continue;
      picked.push(label);
      rest = [...parts.slice(0, i), ...parts.slice(i + n)].join(', ');
      break;
    }
    if (!q.multiSelect && picked.length) break;
  }
  return { picked: back(picked), other: rest.trim() };
}
