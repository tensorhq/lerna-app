/** Request size caps (characters). Over-long input is rejected with 400 before any Claude run. */
export const LIMITS = {
  topic: 500,
  bookTitle: 120,
  text: 20_000, // lesson turn and side follow-up
  question: 2_000,
  exact: 2_000,
  code: 100_000, // a Python block run or edited
  context: 200, // anchor prefix / suffix
} as const;

export function tooLong(field: string, max: number): Response {
  return Response.json({ error: `${field} too long (max ${max} characters)` }, { status: 400 });
}
