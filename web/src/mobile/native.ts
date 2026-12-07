import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { ApiError } from '../api';
import { nativePairing } from './model';

// Contract 2 (notes/android-0.25.0/plan.md): the Capacitor plugin `LonghallDevice`. An older native shell may lack the
// newer methods or state fields: every optional call goes through `optional()` and the UI degrades (hides the control).
export const isNative = Capacitor.isNativePlatform();

export interface LinkState { enabled: boolean; connected: boolean; lastError: string | null; batteryExempt: boolean; delaySec: number; /** 0.25.5 */ doneNotices?: boolean; /** 0.26.4: hold alerts while the web panel had input in the last N s (0 = off) */ deskQuietSec?: number }
export interface OpenTarget { machine: string; sessionId: string }
export interface AppVersion { version: string; versionCode: number }
export interface UpdateInfo { current: AppVersion; available: (AppVersion & { size: number }) | null }
export type LockMode = 'always' | 'grace' | 'never';
export interface NativeState {
  paired: boolean; unlocked: boolean; pairingLink?: string; openNotifications?: boolean; /** 0.26.6: the update notice was tapped */ openUpdate?: boolean;
  /** kept for compatibility (0.24); `link` replaces both in 0.25 */
  notificationsEnabled: boolean; backgroundEnabled: boolean;
  version?: string; versionCode?: number;
  /** 0.25.3: app lock - every time you leave, after 5 minutes in the background, or never (default) */
  lockMode?: LockMode;
  /** 0.25.3: FLAG_SECURE on (screenshots blocked); off by default */
  secureScreen?: boolean;
  link?: LinkState;
  /** the paired hub origin, when the shell reports it (shown in Settings; optional) */
  hubUrl?: string;
  /** set when the app was opened from a notification; consumed once by the shell */
  openSession?: OpenTarget | null;
}
interface Reply { status: number; body: any }
export interface NativeDevicePlugin {
  state(): Promise<NativeState>;
  unlock(): Promise<void>;
  pair(input: { hubUrl: string; code: string; name: string }): Promise<Reply>;
  request(input: { path: string; method: string; body?: any }): Promise<Reply>;
  forget(): Promise<void>;
  configureNotifications(input: { enabled: boolean; background: boolean }): Promise<{ enabled: boolean; background: boolean }>;
  configureLink(input: { enabled: boolean; delaySec?: number; doneNotices?: boolean; deskQuietSec?: number }): Promise<LinkState>;
  requestBatteryExemption(): Promise<{ batteryExempt: boolean }>;
  checkUpdate(): Promise<UpdateInfo>;
  installUpdate(): Promise<{ status: 'installing' | 'permission' }>;
  scanPairingCode(): Promise<{ text: string }>;
  setLockMode(input: { mode: LockMode }): Promise<{ lockMode: LockMode }>;
  setSecureScreen(input: { enabled: boolean }): Promise<{ secureScreen: boolean }>;
  addListener(event: 'unlocked', listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'locked', listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'open', listener: (target: OpenTarget) => void): Promise<PluginListenerHandle>;
  /** 0.26.6: the update notice was tapped while the app was running */
  addListener(event: 'openUpdate', listener: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'link', listener: (link: LinkState) => void): Promise<PluginListenerHandle>;
}
export const NativeDevice = registerPlugin<NativeDevicePlugin>('LonghallDevice');

/** Capacitor rejects a method the native side does not implement with code UNIMPLEMENTED. */
export const isUnimplemented = (e: any) => e?.code === 'UNIMPLEMENTED' || /not implemented/i.test(String(e?.message || ''));
/** Run an optional bridge call: null when this native shell is older and lacks it; other errors propagate. */
export async function optional<T>(call: () => Promise<T>): Promise<T | null> {
  if (!isNative) return null;
  try { return await call(); } catch (e) { if (isUnimplemented(e)) return null; throw e; }
}
/** Listen to a bridge event when the shell has it; returns a remover that is safe to call at any time. */
export function listen(event: 'open' | 'openUpdate' | 'link' | 'locked' | 'unlocked', fn: (data: any) => void): () => void {
  if (!isNative) return () => {};
  let handle: PluginListenerHandle | null = null, gone = false;
  (NativeDevice.addListener as any)(event, fn).then((h: PluginListenerHandle) => { if (gone) h.remove(); else handle = h; }, () => {});
  return () => { gone = true; handle?.remove(); };
}

export async function nativeApi<T>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const result = path === '/api/devices/exchange'
    ? await NativeDevice.pair({ ...nativePairing(opts.body?.code || '', opts.body?.hubUrl || ''), name: opts.body?.name || '' })
    : await NativeDevice.request({ path, method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'), ...(opts.body !== undefined ? { body: opts.body } : {}) });
  if (result.status < 200 || result.status >= 300) {
    if (result.status === 401) window.dispatchEvent(new CustomEvent('longhall:unauthorized'));
    throw new ApiError(result.status, result.body?.error?.code || String(result.status), result.body?.error?.message || 'Hub request failed.');
  }
  return result.body as T;
}
