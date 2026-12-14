// Pure helpers for arXiv references and Atom metadata. No node:* imports:
// the client imports parseArxivRef.

export type ArxivRef = { arxivId: string; version: number | null };

export type ArxivMeta = {
  arxivId: string;
  version: number;
  title: string;
  authors: string[];
  published: string; // YYYY-MM-DD
  abstract: string;
  url: string; // https://arxiv.org/abs/<id>v<n>
  withdrawn: boolean;
};

const NEW_ID = String.raw`\d{4}\.\d{4,5}`;
const OLD_ID = String.raw`[a-z][a-z-]*(?:\.[A-Za-z]{2})?\/\d{7}`;
const ID_RE = new RegExp(`^(${NEW_ID}|${OLD_ID})(?:v(\\d+))?$`);

export function parseArxivRef(input: string): ArxivRef | null {
  let s = (input ?? '').trim();
  if (!s) return null;
  if (/^(?:https?:\/\/)?(?:(?:www|export)\.)?arxiv\.org\//i.test(s)) {
    let u: URL;
    try {
      u = new URL(/^https?:/i.test(s) ? s : `https://${s}`);
    } catch {
      return null;
    }
    if (!/^(?:(?:www|export)\.)?arxiv\.org$/i.test(u.hostname)) return null;
    const m = /^\/(?:abs|pdf|html)\/(.+)$/.exec(u.pathname);
    if (!m) return null;
    s = m[1].replace(/\/+$/, '').replace(/\.pdf$/i, '');
  } else {
    s = s.replace(/^arxiv:\s*/i, '');
  }
  const m = ID_RE.exec(s);
  if (!m) return null;
  return { arxivId: m[1], version: m[2] ? parseInt(m[2], 10) : null };
}

export function paperKey(arxivId: string, version: number): string {
  return `${arxivId.replace(/\//g, '_')}v${version}`;
}

function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const clean = (s: string) => decode(s).replace(/\s+/g, ' ').trim();

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1] : null;
}

export function parseAtom(xml: string): ArxivMeta | null {
  const em = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/.exec(xml);
  if (!em) return null;
  const e = em[1];
  const title = clean(tag(e, 'title') ?? '');
  if (!title || title === 'Error') return null;
  const idText = clean(tag(e, 'id') ?? '');
  const idm = /arxiv\.org\/abs\/(.+)$/.exec(idText);
  if (!idm) return null;
  const ref = ID_RE.exec(idm[1]);
  if (!ref) return null;
  const version = ref[2] ? parseInt(ref[2], 10) : 1;
  const authors: string[] = [];
  for (const a of e.matchAll(/<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/g)) {
    const n = tag(a[1], 'name');
    if (n) authors.push(clean(n));
  }
  const abstract = clean(tag(e, 'summary') ?? '');
  const published = clean(tag(e, 'published') ?? '').slice(0, 10);
  return {
    arxivId: ref[1],
    version,
    title,
    authors,
    published,
    abstract,
    url: `https://arxiv.org/abs/${ref[1]}v${version}`,
    withdrawn: /withdrawn/i.test(abstract),
  };
}
