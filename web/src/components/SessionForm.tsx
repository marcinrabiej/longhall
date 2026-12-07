import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Check, HelpCircle, MonitorDot, ShieldQuestion, X } from 'lucide-react';

type DivProps = ComponentPropsWithoutRef<'div'>;

export const SessionForm = forwardRef<HTMLDivElement, DivProps>(function SessionForm({ className, ...props }, ref) {
  return <div {...props} ref={ref} className={['perm', className].filter(Boolean).join(' ')} />;
});

export function FormHeading({ kind, title, detail, controls }: {
  kind: 'question' | 'permission' | 'terminal'; title: ReactNode; detail?: ReactNode; controls?: ReactNode;
}) {
  const Icon = { question: HelpCircle, permission: ShieldQuestion, terminal: MonitorDot }[kind];
  return <div className="perm-head"><Icon size={16} /><span>{title}</span>{detail && <span className="sub">{detail}</span>}{controls}</div>;
}

export const FormBody = forwardRef<HTMLDivElement, DivProps>(function FormBody(props, ref) {
  return <div {...props} ref={ref} className="perm-body" />;
});

export function FormActions({ className, ...props }: DivProps) {
  return <div {...props} className={['perm-actions', className].filter(Boolean).join(' ')} />;
}

export function FormDecision({ action, busy, children, ...props }: ComponentPropsWithoutRef<'button'> & {
  action: 'allow' | 'deny' | 'answer'; busy?: boolean;
}) {
  const Icon = action === 'deny' ? X : Check;
  return <button type="button" {...props} disabled={busy || props.disabled} className={action === 'deny' ? 'btn danger' : action === 'allow' ? 'btn ok solid' : 'btn primary'}>
    {busy ? <span className="spinner" /> : <Icon size={14} />} {children ?? { allow: 'Allow once', deny: 'Deny', answer: 'Send answer' }[action]}
  </button>;
}
