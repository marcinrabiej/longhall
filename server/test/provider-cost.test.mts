import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerCost } from '../src/provider-cost.mjs';
const row = { model: 'gpt-6-astra', input: 300000, cached: 250000, write: 0, output: 1000, prompt: 300000, requests: 1 };
test('USD prices cache once and applies the long-context output rate separately', () => {
  const c = providerCost([row]);
  assert.equal(c.usd, 1.575); assert.equal(c.unknown, 0);
});
test('mixed models, subagent rows, missing rates and missing telemetry are explicit', () => {
  const c = providerCost([row, { ...row, model: 'gpt-6.1-sol', input: 10000, cached: 5000, prompt: 10000 }, { ...row, model: 'future-model' }]);
  assert.ok(Math.abs(c.usd! - 1.5955) < 1e-9); assert.equal(c.unknown, 1); assert.equal(c.models.length, 2);
  assert.equal(providerCost(undefined).usd, null);
  assert.equal(providerCost([{ ...row, model: null }]).usd, null);
});
test('Antigravity estimated model and scheduled API price changes are disclosed', () => {
  const r = { ...row, model: 'gemini-4-argon-high', input: 1000000, cached: 0, output: 0, estimatedModel: true };
  assert.equal(providerCost([r], Date.UTC(2026, 10, 18)).usd, 2);
  const after = providerCost([r], Date.UTC(2026, 11, 1));
  assert.equal(after.usd, 4); assert.equal(after.estimatedModel, true);
});
test('cache writes replace ordinary input and invalid counts cannot produce NaN or negative cost', () => {
  const c = providerCost([{ ...row, input: 1000000, cached: 0, write: 1000000, output: 0, prompt: 1000000 }]);
  assert.equal(c.usd, 25); assert.equal(c.cacheWriteEstimated, true);
  assert.equal(providerCost([{ ...row, input: -1, cached: Infinity, output: NaN }]).usd, 0);
});
test('Gemini 4 Neon and Hydrogen are priced at every effort, including xhigh', () => {
  const r = { ...row, input: 1000000, cached: 0, output: 1000000, prompt: 1000000 };
  assert.equal(providerCost([{ ...r, model: 'gemini-4-neon-xhigh' }]).usd, 18);
  assert.equal(providerCost([{ ...r, model: 'gemini-4-neon-low' }]).usd, 18);
  assert.equal(providerCost([{ ...r, model: 'gemini-4-hydrogen-high' }]).usd, 9);
  assert.equal(providerCost([{ ...r, model: 'gemini-4-hydrogen', cached: 1000000 }]).usd, 7.575);
});
