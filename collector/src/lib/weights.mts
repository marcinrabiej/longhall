// Limit units (LU) and API price lists (USD equivalent). Values live in collector/weights.json - they are priors for calibration.
import type { MsgRecord } from '../collect.mjs';

export interface TokenWeights { input: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; output: number; }
export interface ModelFactor { factor: number; status: string; source?: string; }
export interface Price {
  input: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; output: number;
  fast?: { multiplier: number; source?: string };
  longContext?: { aboveInputTokens: number; multiplier: number; source?: string };
  source?: string;
}
export interface Weights {
  lu: { tokenWeights: TokenWeights; modelFactors: Record<string, ModelFactor>; defaultModelFactor: number };
  weekly: {
    luPerPercent: number; usdPerPercent: number;
    /** plan name (informational) */
    plan?: string;
    /** fallback weekly reset anchor (ISO UTC), used when there is no statusline log */
    resetAnchorUtc?: string;
    /** models that may be billed from a separate pool (credits), e.g. Fable 5.1 */
    separatePoolModels?: string[];
    /** whether separatePoolModels count toward the weekly limit (default true) */
    separatePoolCounts?: boolean;
  };
  prices: Record<string, Price>;
  modelAliases?: Record<string, string>;
  ignoreModels?: string[];
}

/**
 * Normalizes a model id: aliases from weights.json, strip the context window suffix (`claude-opus-5[1m]` -> `claude-opus-5`),
 * then strip a date suffix (-YYYYMMDD).
 */
export function canonicalModel(model: string, w: Weights): string {
  if (w.modelAliases && w.modelAliases[model]) return w.modelAliases[model];
  const ctx = /^(.*?)\[[^\]]*\]$/.exec(model);
  if (ctx) return canonicalModel(ctx[1], w);
  const m = /^(.*)-\d{8}$/.exec(model);
  if (m) return w.modelAliases?.[m[1]] ?? m[1];
  return model;
}

/** Whether a model's usage counts toward the weekly limit (Fable 5.1 may use a separate credit pool - switch in weights.json). */
export function countsTowardWeekly(model: string, w: Weights): boolean {
  const sep = w.weekly.separatePoolModels || [];
  if (!sep.length || w.weekly.separatePoolCounts !== false) return true;
  return !sep.includes(canonicalModel(model, w));
}

/** Copy of the weights with the separate-pool switch overridden (report --fable-separate, server). */
export function withSeparatePool(w: Weights, counts: boolean): Weights {
  return { ...w, weekly: { ...w.weekly, separatePoolCounts: counts } };
}

export function modelFactor(model: string, w: Weights): { factor: number; known: boolean } {
  const f = w.lu.modelFactors[canonicalModel(model, w)];
  return f ? { factor: f.factor, known: true } : { factor: w.lu.defaultModelFactor, known: false };
}

type Tok = Pick<MsgRecord, 'in' | 'cw5' | 'cw1h' | 'cr' | 'out' | 'model'> & { speed?: string | null };

/** LU of a message split by token type (already multiplied by the model factor). */
export function luParts(m: Tok, w: Weights) {
  const tw = w.lu.tokenWeights;
  const { factor } = modelFactor(m.model, w);
  const input = m.in * tw.input * factor;
  const cw = (m.cw5 * tw.cacheWrite5m + m.cw1h * tw.cacheWrite1h) * factor;
  const cr = m.cr * tw.cacheRead * factor;
  const out = m.out * tw.output * factor;
  return { input, cacheWrite: cw, cacheRead: cr, output: out, total: input + cw + cr + out };
}

export function computeLU(m: Tok, w: Weights): number {
  return luParts(m, w).total;
}

/** USD equivalent from the API price list (USD per 1M tokens). null = no price for the model. */
export function computeUSD(m: Tok, w: Weights): number | null {
  const p = w.prices[canonicalModel(m.model, w)];
  if (!p) return null;
  let mult = 1;
  if (m.speed && m.speed !== 'standard' && p.fast) mult *= p.fast.multiplier;
  if (p.longContext && m.in + m.cw5 + m.cw1h + m.cr > p.longContext.aboveInputTokens) mult *= p.longContext.multiplier;
  const usd = (m.in * p.input + m.cw5 * p.cacheWrite5m + m.cw1h * p.cacheWrite1h + m.cr * p.cacheRead + m.out * p.output) / 1e6;
  return usd * mult;
}

export function pctFromLU(lu: number, w: Weights): number { return (lu / w.weekly.luPerPercent); }
export function pctFromUSD(usd: number, w: Weights): number { return (usd / w.weekly.usdPerPercent); }

/**
 * Start of the limit week containing instant t, given a reset anchor anchorMs (any known reset).
 * Resets happen every exactly 7 x 24 h in UTC (observed resets weeks apart lie on the same grid).
 * The reset instant already belongs to the new week. NaN when the anchor is unknown.
 */
export function weekStartOf(anchorMs: number, t: number): number {
  const W = 7 * 86400e3;
  if (Number.isNaN(anchorMs)) return NaN;
  return anchorMs - Math.ceil((anchorMs - t) / W) * W;
}
