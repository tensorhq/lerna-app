'use client';

import { createContext } from 'react';
import type { CodeTarget } from '@/lib/repo/links';

/**
 * Links into the repo's code (`code:<path>#L<a>-L<b>` hrefs). `resolve` checks a target against the clone's
 * file list (null: not there, so the link is plain text); `open` shows it in the code view.
 * Without a provider, every `code:` link is plain text.
 */
export type CodeLinks = {
  resolve(t: CodeTarget): CodeTarget | null;
  open(t: CodeTarget): void;
};

export const CodeLinksContext = createContext<CodeLinks | null>(null);
