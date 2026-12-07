// 0.26.12: number and path formatters without value imports (the phone's menu model and node --test use them)

export function fmtTok(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '-';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)} G`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)} M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)} k`;
  return String(Math.round(n));
}

export function fmtUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '-';
  if (n < 0.01 && n > 0) return '< $0.01';
  return '$' + (n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2));
}

export function fmtPct(x: number | null | undefined): string {
  if (x == null || !Number.isFinite(x)) return '-';
  if (x > 0 && x < 0.01) return '< 0.01%';
  return `${x.toFixed(x < 10 ? 2 : 1)}%`;
}

export const homeShort = (p: string | null | undefined) => (p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
