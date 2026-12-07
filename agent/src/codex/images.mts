import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { RpcError, ERR } from '../rpc.mjs';

/** Native image inputs must be uploads made for this exact thread, never arbitrary machine paths. */
export function codexImages(stateDir: string, sessionId: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 6 || value.some(x => typeof x !== 'string' || x.length > 4096)) throw new RpcError(ERR.PARAMS, 'images: up to six uploaded image paths');
  return value.map(path => {
    try {
      const dir = join(stateDir, 'uploads');
      if (path !== join(dir, basename(path)) || !/\.(png|jpg|gif|webp)$/.test(path)) throw new Error();
      const st = lstatSync(path);
      if (!st.isFile() || st.isSymbolicLink() || st.size < 1 || st.size > 12 << 20 || realpathSync(path) !== join(realpathSync(dir), basename(path))) throw new Error();
      if (JSON.parse(readFileSync(`${path}.json`, 'utf8')).sessionId !== sessionId) throw new Error();
      return path;
    } catch { throw new RpcError(ERR.PARAMS, 'Image unavailable or not uploaded for this Codex thread; attach it again', { notSent: true }); }
  });
}
