/** Browser-safe: is this text a single path to a PDF? (The server normalizes and checks it.) */
export function looksLikePdfPath(text: string): boolean {
  let t = text.trim();
  if (!t || /[\r\n]/.test(t)) return false;
  const q = t[0];
  if ((q === '"' || q === "'") && t.length >= 2 && t.endsWith(q)) t = t.slice(1, -1).trim();
  if (!(t.startsWith('/') || t.startsWith('~/') || t.startsWith('file://'))) return false;
  // Spaces (escaped or not) are left for the server's normalizer to sort out.
  return /\.pdf$/i.test(t);
}
