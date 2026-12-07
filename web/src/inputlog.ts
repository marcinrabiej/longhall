// Temporary input diagnostics (0.14.1, until 10.11.2026): a dictation tool (Wispr Flow) inserts the first text into the
// composer but "copies to clipboard" the second time. The panel reports focus, paste and input events of the page -
// event types, targets and lengths only, never the text - to POST /api/client-log (hub: client-input.jsonl).
const UNTIL = Date.parse('2026-11-10T00:00:00Z');

export function installInputLog() {
  if (Date.now() > UNTIL || (window as any).__lhInputLog) return;
  (window as any).__lhInputLog = true;
  const tab = Math.random().toString(36).slice(2, 8);
  const t0 = performance.now();
  let buf: any[] = [];
  const ta = () => document.querySelector<HTMLTextAreaElement>('.composer textarea');
  const desc = (el: any) => !el ? null : el === ta() ? 'composer' : `${el.tagName || el.constructor?.name}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`;
  const log = (ev: string, x: Record<string, unknown> = {}) => buf.push({ ms: Math.round(performance.now() - t0), ev, hash: location.hash.slice(0, 80), active: desc(document.activeElement), focus: document.hasFocus(), ...x });
  const send = (beacon = false) => {
    if (!buf.length) return;
    const body = JSON.stringify({ tab, events: buf }); buf = [];
    if (beacon && navigator.sendBeacon) navigator.sendBeacon('/api/client-log', new Blob([body], { type: 'application/json' }));
    else fetch('/api/client-log', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
  };
  log('load', { nav: (performance.getEntriesByType('navigation')[0] as any)?.type, ua: navigator.userAgent.slice(-60) });
  for (const ev of ['focusin', 'focusout']) document.addEventListener(ev, e => log(ev, { target: desc(e.target), related: desc((e as FocusEvent).relatedTarget) }), true);
  window.addEventListener('blur', () => log('window-blur'));
  window.addEventListener('focus', () => log('window-focus'));
  document.addEventListener('visibilitychange', () => log('visibility', { state: document.visibilityState }));
  window.addEventListener('pagehide', () => { log('pagehide'); send(true); });
  document.addEventListener('keydown', e => { if (e.metaKey || e.ctrlKey || e.key.length > 1) log('keydown', { key: e.key.length > 1 ? e.key : e.key.toLowerCase(), meta: e.metaKey, ctrl: e.ctrlKey, target: desc(e.target) }); }, true);
  document.addEventListener('paste', e => log('paste', { target: desc(e.target), len: e.clipboardData?.getData('text/plain').length ?? null, types: [...(e.clipboardData?.types || [])] }), true);
  window.addEventListener('paste', e => log('paste-end', { prevented: e.defaultPrevented }));
  document.addEventListener('beforeinput', e => log('beforeinput', { type: (e as InputEvent).inputType, dataLen: (e as InputEvent).data?.length ?? null, target: desc(e.target) }), true);
  window.addEventListener('beforeinput', e => { if (e.defaultPrevented) log('beforeinput-prevented'); });
  document.addEventListener('input', e => log('input', { type: (e as InputEvent).inputType, target: desc(e.target), valueLen: (e.target as any)?.value?.length ?? null }), true);
  let last = ta(), lastDisabled = last?.disabled;
  setInterval(() => {
    const t = ta();
    if (t !== last) { log('composer-replaced', { present: !!t }); last = t; }
    if (t && t.disabled !== lastDisabled) { log('composer-disabled', { disabled: t.disabled }); lastDisabled = t.disabled; }
  }, 250);
  setInterval(() => send(), 3000);
}
