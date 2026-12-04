import type { ReactNode, KeyboardEvent, MouseEvent } from 'react';
import { openFromElement } from '../filePreview';

/** A file path in the conversation that opens in the right panel (0.23.43). Cmd/Ctrl+click is the same (no tab). */
export function FileRef({ machine, sessionId, path, children, code = true, title }: { machine: string; sessionId: string; path: string; children: ReactNode; code?: boolean; title?: string }) {
  const open = (e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => { e.preventDefault(); e.stopPropagation(); openFromElement(e.currentTarget, machine, sessionId, path); };
  const props = {
    className: code ? 'file-ref' : 'file-ref plain', role: 'link', tabIndex: 0, 'data-file-path': path, 'data-testid': 'file-ref',
    title: title || `Open ${path} in the side panel`,
    onClick: open, onKeyDown: (e: KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter' || e.key === ' ') open(e); },
  };
  return code ? <code {...props}>{children}</code> : <a href="#" {...props}>{children}</a>;
}
