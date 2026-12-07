export interface DecisionRelay {
  id: string; actor: string; source: { machine: string; sessionId: string };
  machine: string; sessionId: string; quote: string; subject: string; decidedAt: string; recordedAt: string;
  delivery: string; error: string | null; revokedAt: string | null; revokedBy: string | null; reason: string | null;
}
export function relayStatus(r: DecisionRelay): string {
  if (r.revokedAt) return 'Revoked';
  if (r.delivery === 'delivered') return 'Delivered';
  if (r.delivery === 'pending') return 'Pending delivery (not authorization)';
  if (r.delivery === 'refused') return 'Not delivered - the session refused it (retry with the same requestId)';
  return 'Delivery uncertain (not authorization)';
}
export const relayPath = (id: string) => `/api/relays/${encodeURIComponent(id)}`;
