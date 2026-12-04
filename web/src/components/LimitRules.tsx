// Usage limits of a routine (0.22.0), shared by the session routine page and the order routine dialog: one row per
// rule (limit, "skip at", "stop at", remove), "Add limit", the retry field and the problems to fix before saving.
// The mapping, validation and payload are in ../routineLimits.ts.
import { Plus, X } from 'lucide-react';
import { cls } from '../util';
import { MAX_LIMIT_RULES, nextRule, type LimitIssue, type LimitsForm, type LimitRuleForm } from '../routineLimits';

/** Number input with its unit inside the box ("30 min", "85 %"). */
export function Num({ value, onChange, unit, min, max, step, placeholder, testId, label, invalid }: {
  value: string; onChange: (v: string) => void; unit: string; min: number; max: number; step?: number; placeholder?: string; testId: string; label?: string; invalid?: boolean;
}) {
  return (
    <span className="rt-num">
      <input className="input" type="number" inputMode="numeric" min={min} max={max} step={step} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        aria-label={label} aria-invalid={invalid || undefined} data-testid={testId} />
      <span className="rt-unit" aria-hidden>{unit}</span>
    </span>
  );
}

export function LimitRules({ value, onChange, options, issues }: {
  value: LimitsForm; onChange: (v: LimitsForm) => void; options: { id: string; label: string }[]; issues: LimitIssue[];
}) {
  const setRule = (i: number, patch: Partial<LimitRuleForm>) => onChange({ ...value, rules: value.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const remove = (i: number) => onChange({ ...value, rules: value.rules.filter((_, j) => j !== i) });
  const next = nextRule(value, options);
  const add = () => { if (next) onChange({ ...value, rules: [...value.rules, next] }); };
  const bad = (i: number, field: LimitIssue['field']) => issues.some(x => x.row === i && x.field === field);
  const blockIssues = issues.filter(x => x.field !== 'retry');
  const retryIssue = issues.find(x => x.field === 'retry');
  return (
    <>
      <div className="field rt-limits" data-testid="routine-limits" role="group" aria-labelledby="rt-limits-t">
        <span id="rt-limits-t">Usage limits</span>
        {value.rules.length > 0 ? <div className="rt-limit-rows">
          <div className="rt-limit-row rt-limit-head" aria-hidden><span>Limit</span><span>Skip at</span><span>Stop at</span><span /></div>
          {value.rules.map((r, i) => {
            const used = new Set(value.rules.filter((_, j) => j !== i).map(x => x.limitId));
            return (
              <div key={i} className="rt-limit-row" data-testid="routine-limit-row">
                <select className="input" value={r.limitId} onChange={e => setRule(i, { limitId: e.target.value })} aria-label={`Limit ${i + 1}`} aria-invalid={bad(i, 'limit') || undefined} data-testid={`routine-limit-id-${i}`}>
                  {!r.limitId && <option value="">choose a limit</option>}
                  {options.map(o => <option key={o.id} value={o.id} disabled={used.has(o.id)}>{o.label}</option>)}
                </select>
                <label className="rt-limit-cell"><span className="rt-limit-cap">Skip at</span>
                  <Num value={r.skip} onChange={v => setRule(i, { skip: v })} min={1} max={100} unit="%" placeholder="none" label={`Skip at, limit ${i + 1}`} invalid={bad(i, 'skip')} testId={`routine-limit-skip-${i}`} />
                </label>
                <label className="rt-limit-cell"><span className="rt-limit-cap">Stop at</span>
                  <Num value={r.stop} onChange={v => setRule(i, { stop: v })} min={1} max={100} unit="%" placeholder="none" label={`Stop at, limit ${i + 1}`} invalid={bad(i, 'stop')} testId={`routine-limit-stop-${i}`} />
                </label>
                <button type="button" className="btn ghost icon sm rt-limit-x" onClick={() => remove(i)} aria-label={`Remove limit ${i + 1}`} title="Remove this limit" data-testid={`routine-limit-remove-${i}`}><X size={14} /></button>
              </div>
            );
          })}
        </div> : <div className="faint rt-limit-none">No limit conditions: runs start whatever the usage.</div>}
        {value.rules.length < MAX_LIMIT_RULES && <div><button type="button" className="btn sm" onClick={add} disabled={!next} title={next ? undefined : 'Every known limit is already used'} data-testid="routine-limit-add"><Plus size={13} /> Add limit</button></div>}
        <span className="hint">A run is skipped when any limit is at or above its skip value, or already at its stop value. A running run is interrupted when a limit reaches its stop value; the session stays open.</span>
        {blockIssues.length > 0 && <div className="rt-limit-errs" role="alert" data-testid="routine-limits-errors">{blockIssues.map(x => <div key={`${x.row}-${x.field}-${x.text}`}>{x.text}</div>)}</div>}
      </div>
      <label className="field rt-limit-retry"><span>Retry a skipped run within</span>
        <Num value={value.retry} onChange={v => onChange({ ...value, retry: v })} min={1} max={168} step={1} unit="h" placeholder="off" invalid={!!retryIssue} testId="routine-limit-retry" />
        <span className={cls('hint', retryIssue && 'err')} data-testid="routine-limit-retry-hint">{retryIssue ? retryIssue.text : 'Runs once when the limit allows it again, before the next scheduled run.'}</span>
      </label>
    </>
  );
}
