// Dictation into ANY text field of the panel (0.14.3). Wispr Flow puts the dictated text on the clipboard, presses
// Cmd+V and restores the old clipboard right away; Chrome reads the clipboard again when it inserts and finds the
// restored content, so nothing was inserted. The composer already inserted the paste event's text itself; this does
// the same for every other input and textarea (dialog "Other answer", denial reason, routine editor, rename ...).
// Registered on window (bubble phase): it runs after the composer's document listener and skips a handled paste.

const TEXT_INPUT = /^(text|search|url|email|tel|password|)$/;

export function installPasteFix() {
  window.addEventListener('paste', (e: ClipboardEvent) => {
    if (e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (!t) return;
    const isArea = t.tagName === 'TEXTAREA';
    const isInput = t.tagName === 'INPUT' && TEXT_INPUT.test(((t as HTMLInputElement).getAttribute('type') || '').toLowerCase());
    if (!isArea && !isInput) return;
    const el = t as HTMLInputElement | HTMLTextAreaElement;
    if (el.disabled || el.readOnly) return;
    if ((e.clipboardData?.files.length ?? 0) > 0) return;
    const txt = e.clipboardData?.getData('text/plain');
    if (!txt) return;
    e.preventDefault();
    // execCommand keeps the undo history and fires input (React and DictInput see it); setRangeText as the fallback
    if (!document.execCommand?.('insertText', false, isInput ? txt.replace(/\r?\n/g, ' ') : txt)) {
      const v = isInput ? txt.replace(/\r?\n/g, ' ') : txt;
      el.setRangeText(v, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}
