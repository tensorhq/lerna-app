/**
 * Whether Escape on a page should leave it (go back to the lessons): not while focus is in a text field
 * that has text or unsaved changes, where Escape belongs to the typing.
 */
export function escapeLeaves(focused: Element | null, dirty: boolean): boolean {
  const tag = focused?.tagName;
  const typing = tag === 'TEXTAREA' || (tag === 'INPUT' && !['radio', 'checkbox', 'button', 'submit'].includes((focused as HTMLInputElement).type))
    || (focused as HTMLElement | null)?.isContentEditable === true;
  if (!typing) return true;
  return (focused as HTMLInputElement).value === '' && !dirty;
}
