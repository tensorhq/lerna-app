type KeyLike = { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean };

/** Tab in an empty field takes the placeholder as the value (null: let the key do what it normally does). */
export function placeholderOnTab(e: KeyLike, value: string, placeholder: string): string | null {
  if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return null;
  return value.trim() ? null : placeholder;
}
