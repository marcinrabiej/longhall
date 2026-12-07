// User configuration in ~/.config/longhall (or $LONGHALL_CONFIG_DIR / $LONGHALL_PREFIX/config).
// Product defaults stay in the repo (collector/weights.json); per-user files only override or add.
// Runtime imports: node:* only (type imports are erased), so the server can reuse this module as is.
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Weights } from './weights.mjs';
import type { RoutineDef } from './routines.mjs';
import type { MachineCfg } from './aggregate.mjs';

const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

/** Config dir: $LONGHALL_CONFIG_DIR || ($LONGHALL_PREFIX ? <prefix>/config) || ~/.config/longhall. */
export function configDir(): string {
  const env = process.env;
  if (env.LONGHALL_CONFIG_DIR) return expandHome(env.LONGHALL_CONFIG_DIR);
  if (env.LONGHALL_PREFIX) return join(expandHome(env.LONGHALL_PREFIX), 'config');
  return join(homedir(), '.config', 'longhall');
}

const isPlainObject = (v: unknown): v is Record<string, any> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Plain-object deep merge: nested objects merge, arrays and scalars from the override replace. Inputs are not mutated. */
export function deepMerge<T>(base: T, override: any): T {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override as T;
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** Reads a JSON file; missing file = undefined, invalid JSON = Error naming the file. */
function readJsonFile(path: string): any {
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, 'utf8');
  try { return JSON.parse(text); } catch (e: any) { throw new Error(`Invalid JSON in ${path}: ${e?.message || e}`); }
}

/** Product defaults deep-merged with the optional user override file (missing override = defaults only). */
export function loadWeightsFile(defaultsPath: string, overridePath: string | null = join(configDir(), 'weights.json')): Weights {
  const base = readJsonFile(defaultsPath);
  if (base === undefined) throw new Error(`Weights defaults not found: ${defaultsPath}`);
  if (!overridePath) return base as Weights;
  const over = readJsonFile(overridePath);
  if (over !== undefined && !isPlainObject(over)) throw new Error(`Invalid weights override in ${overridePath}: expected a JSON object`);
  return deepMerge(base as Weights, over);
}

/** Routine registry ({routines: [...]} or a bare array); missing file = []. */
export function loadRoutinesFile(path: string = join(configDir(), 'routines.json')): RoutineDef[] {
  const j = readJsonFile(path);
  if (j === undefined) return [];
  const list = Array.isArray(j) ? j : j?.routines;
  if (!Array.isArray(list)) throw new Error(`Invalid routines file ${path}: expected {"routines": [...]}`);
  return list as RoutineDef[];
}

/** Machines to collect from ({machines: [...]} or a bare array); missing file = null. */
export function loadMachinesFile(path: string = join(configDir(), 'machines.json')): MachineCfg[] | null {
  const j = readJsonFile(path);
  if (j === undefined) return null;
  const list = Array.isArray(j) ? j : j?.machines;
  if (!Array.isArray(list)) throw new Error(`Invalid machines file ${path}: expected {"machines": [...]}`);
  return list as MachineCfg[];
}
