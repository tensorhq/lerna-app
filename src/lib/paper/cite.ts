// Pure (no node:* imports): shared by the server and the client.

function lastName(full: string): string {
  const parts = full.trim().split(/\s+/);
  return parts[parts.length - 1] ?? '';
}

export function citation(m: {
  authors: string[]; published: string; title: string; arxivId: string; version: number;
  origin?: 'arxiv' | 'file'; fileName?: string | null; fetchedAt?: number;
}): string {
  const names = m.authors.map(lastName).filter(Boolean);
  let who: string;
  if (names.length > 3) who = `${names.slice(0, 3).join(', ')} et al.`;
  else if (names.length === 3) who = `${names[0]}, ${names[1]} and ${names[2]}`;
  else if (names.length === 2) who = `${names[0]} and ${names[1]}`;
  else who = names[0] ?? '';
  if (m.origin === 'file') {
    const title = m.title.trim().replace(/\.$/, '');
    const added = new Date(m.fetchedAt ?? 0).toISOString().slice(0, 10);
    return `${title}. ${who ? `${who}. ` : ''}${m.fileName ?? 'PDF'}, added ${added}.`;
  }
  const year = m.published.slice(0, 4);
  const title = m.title.trim().replace(/\.$/, '');
  return `${who} (${year}). ${title}. arXiv:${m.arxivId}v${m.version}.`;
}
