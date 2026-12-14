'use client';

import { createContext } from 'react';
import type { PaperHit } from '@/lib/paper/quote';

export type PaperLinkHit = PaperHit | { page: number };

/**
 * Links into the paper (`paper:<target>` hrefs, after `paperLinkify`). `resolve` finds a target in the
 * paper's text (null: not found, so the link is plain text); `open` scrolls the PDF to the hit.
 * Without a provider, every `paper:` link is plain text.
 */
export type PaperLinks = {
  resolve(target: string): PaperLinkHit | null;
  open(hit: PaperLinkHit): void;
};

export const PaperLinksContext = createContext<PaperLinks | null>(null);
