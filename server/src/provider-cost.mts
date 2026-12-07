import type { CostUsage } from '../../agent/src/costUsage.mjs';

// Standard API-equivalent token prices, checked 2026-11-30. Not subscription billing.
// https://developers.openai.com/api/docs/pricing.md
// https://ai.google.dev/gemini-api/docs/pricing.md
// Input includes cache reads/writes; reasoning is already included in output.
const openai: Record<string, [number, number, number]> = {
  'gpt-6.2-astra': [8, 40, .4], 'gpt-6.2-sol': [2, 10, .1],
  'gpt-6-astra': [10, 50, 1], 'gpt-6.1-sol': [2, 10, .1],
  'gpt-6.1-terra': [1, 5, .05], 'gpt-6-sol': [2, 10, .2],
  'gpt-5.6-sol': [4, 20, .4], 'gpt-5.5': [5, 30, .5], 'gpt-5.4': [2.5, 15, .25],
};
const safe = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
function rates(model: string, prompt: number, now: number): [number, number, number] | null {
  const id = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  if (openai[id]) { const [i, o, c] = openai[id]; return prompt > 272000 ? [i * 2, o * 1.5, c * 2] : [i, o, c]; }
  const gemini = id.replace(/-(?:low|medium|high|xhigh|minimal)$/, '');
  if (/^gemini-4-(?:carbon|argon)$/.test(gemini)) return now < Date.UTC(2026, 11, 1) ? [2, 10, .1] : [4, 20, .2];
  if (gemini === 'gemini-4-neon') return [3, 15, .15];
  if (gemini === 'gemini-4-hydrogen') return [1.5, 7.5, .075];
  if (gemini === 'gemini-3.8-flash') return now < Date.UTC(2027, 0, 1) ? [.75, 3.75, .075] : [1.5, 7.5, .15];
  if (/^gemini-3.1-pro-preview(?:-customtools)?$/.test(gemini)) return prompt > 200000 ? [4, 18, .4] : [2, 12, .2];
  return null;
}

export function providerCost(rows: CostUsage[] | undefined, now = Date.now()) {
  let usd = 0, unknown = 0, counted = 0, estimatedModel = false, cacheWriteEstimated = false;
  const models = new Map<string, { model: string; usd: number; requests: number }>();
  for (const row of Array.isArray(rows) ? rows : []) {
    const rate = row.model ? rates(row.model, safe(row.prompt), now) : null;
    if (!rate) { unknown += safe(row.requests) || 1; continue; }
    const input = safe(row.input), cached = Math.min(input, safe(row.cached)), write = Math.min(input - cached, safe(row.write));
    // Codex does not record the cache TTL. Use the short-write API equivalent, disclosed in the tooltip.
    const value = ((input - cached - write) * rate[0] + cached * rate[2] + write * rate[0] * 1.25 + safe(row.output) * rate[1]) / 1e6;
    usd += value; counted += safe(row.requests); estimatedModel ||= !!row.estimatedModel; cacheWriteEstimated ||= write > 0;
    const m = models.get(row.model!) || { model: row.model!, usd: 0, requests: 0 }; m.usd += value; m.requests += safe(row.requests); models.set(row.model!, m);
  }
  return { usd: counted ? usd : null, unknown, estimatedModel, cacheWriteEstimated, models: [...models.values()], priceDate: new Date(now).toISOString().slice(0, 10), basis: 'standard-api-equivalent' };
}
