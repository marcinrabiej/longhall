// 0.18.2: a section of a Settings tab (Dispatcher, Display, Audit log).
import type { ReactNode } from 'react';

/** One section of a settings tab: a serif heading, an optional note on the right (where it applies) and its rows. */
export function SetSection({ title, note, intro, aside, children, testId }: { title: string; note?: ReactNode; intro?: ReactNode; aside?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="set-sec" data-testid={testId}>
      <header className="set-sec-head">
        <h2>{title}</h2>
        {note && <span className="set-note">{note}</span>}
        {aside && <span className="set-aside">{aside}</span>}
      </header>
      {intro && <p className="set-intro">{intro}</p>}
      {children}
    </section>
  );
}
