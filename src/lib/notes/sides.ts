import { isMessageAnchor, type Message, type SideQuestion } from '../types';

/**
 * The outline step a side question belongs to: the step of the segment containing its anchor text
 * in the anchored message. If several occurrences exist, the one matching prefix+exact+suffix wins,
 * else the first. When the text is gone, falls back to the message's first segment; a message with
 * no segments (user or legacy) or a missing message gives null.
 */
export function stepOfSide(sq: SideQuestion, messages: Message[]): string | null {
  const anchor = sq.anchor;
  if (!isMessageAnchor(anchor)) return sq.stepId;
  const msg = messages.find((m) => m.id === anchor.messageId);
  if (!msg || !msg.segments || msg.segments.length === 0) return null;
  const { exact, prefix, suffix } = anchor;
  let offset = exact ? msg.content.indexOf(exact) : -1;
  if (offset >= 0) {
    const full = msg.content.indexOf(prefix + exact + suffix);
    if (full >= 0 && prefix + exact + suffix !== exact) offset = full + prefix.length;
  }
  if (offset < 0) return msg.segments[0].stepId;
  const seg = msg.segments.find((s) => offset >= s.start && offset < s.end);
  return (seg ?? msg.segments[0]).stepId;
}
