// 0.16.30: a role chip (orders, routines) named per the names setting (naming.ts); `compact` where space is short: in
// norse style the persona alone, the full name and the role id in the tooltip.
import { useRoleNames } from '../roles';

export function RoleChip({ machine, role, compact = false }: { machine: string | null | undefined; role: string; compact?: boolean }) {
  const n = useRoleNames()(machine, role, compact);
  const hint = n.hint ? `${n.hint} (role ${role})` : `role ${role}`;
  return <span className="chip role" title={hint} aria-label={n.hint || n.text} data-testid="role-chip" data-role={role}>{n.text}</span>;
}
