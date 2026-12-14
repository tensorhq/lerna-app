import fs from 'node:fs';
import path from 'node:path';
import type { BookChapterInput } from '@/lib/export/book';

const read = (f: string) => fs.readFileSync(path.join(import.meta.dirname, f), 'utf8');

/** A one-chapter fixture book: math, tables (one wide), code (one long line), margin notes (Markdown
 * answers, one falling back to its gist) and `]` in titles. */
export const fixtureBook = { title: 'Linear Algebra — Notes & Sketches [v2]' };

export const fixtureChapters: BookChapterInput[] = [
  {
    lessonId: 'lesson-la',
    title: 'Vectors & inner products [part 1]',
    createdAt: Date.UTC(2026, 2, 3),
    updatedAt: Date.UTC(2026, 11, 9),
    sections: [
      { stepId: 'step-1', title: 'Dot products and norms', body: read('step-1.md'), margins: { 'sq-1': 'The norm is the square root of $v \\cdot v$.' } },
      { stepId: 'step-2', title: 'Orthogonality', body: read('step-2.md'), margins: {} },
      { stepId: 'step-3', title: 'Not taught yet', body: null, margins: {} },
      {
        stepId: 'step-4', title: 'Arrays a[i] and tensors', body: read('step-edge.md'),
        margins: { 'sq-3': 'Mostly: both default to `float32`? No — NumPy uses *float64*; see $\\mathbb{R}^{n}$.\n\n- one\n- two' },
      },
    ],
    extras: {
      keyIdeas: '- The dot product measures alignment: $u \\cdot v = \\|u\\|\\|v\\|\\cos\\theta$.\n- Orthogonal means $u \\cdot v = 0$.',
      review: '1. Compute $\\langle (1,2), (3,4) \\rangle$.\n2. When are two vectors orthogonal?',
    },
    questions: { 'sq-1': 'Why is the norm a square root?', 'sq-2': 'Where does the 50% come from?', 'sq-3': 'Is `float32` the default?' },
    numbers: { 'sq-1': 1, 'sq-2': 2, 'sq-3': 3 },
    gists: { 'sq-1': 'Because of Pythagoras.', 'sq-2': 'It is an estimate for small n.' },
  },
];
