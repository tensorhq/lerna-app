export function layoutPins(
  items: { id: string; anchorTop: number; height: number }[],
  gap = 8,
): { id: string; top: number }[] {
  const sorted = [...items].sort((a, b) => a.anchorTop - b.anchorTop); // stable
  let prevBottom = -Infinity;
  return sorted.map(it => {
    const top = Math.max(it.anchorTop, prevBottom + gap);
    prevBottom = top + it.height;
    return { id: it.id, top };
  });
}
