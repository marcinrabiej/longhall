/** Provider-neutral token buckets. Input includes cached and cache-write tokens;
 * reasoning is already part of output. Buckets retain model and prompt size. */
export interface CostUsage { model: string | null; input: number; cached: number; write: number; output: number; prompt: number; requests: number; estimatedModel?: boolean }
export function costBucket(rows: CostUsage[], row: CostUsage) {
  const band = (n: number) => n > 272000 ? 2 : n > 200000 ? 1 : 0;
  const old = rows.find(r => r.model === row.model && band(r.prompt) === band(row.prompt) && !!r.estimatedModel === !!row.estimatedModel);
  if (!old) rows.push({ ...row });
  else { old.input += row.input; old.cached += row.cached; old.write += row.write; old.output += row.output; old.requests += row.requests; }
}
