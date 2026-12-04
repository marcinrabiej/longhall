// 0.18.12: what a text field holds while a composition (dictation, IME) is in progress. Chrome puts the
// composed text into the field's value at once; WebKit (Safari, the Mac app) can keep dictated text as marked text
// outside the value until it is committed - then the value alone looked empty ("Send answer" off, the placeholder
// drawn under the text). The field counts the composed text in either case.

/** The field's text with the composition in progress: the value, plus the composed text when the value lacks it. */
export function composedValue(value: string, comp: { data: string } | null | undefined): string {
  const data = comp?.data || '';
  if (!data || value.includes(data)) return value;
  return value + data;
}
