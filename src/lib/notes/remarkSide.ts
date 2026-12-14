import type { Root, Parent, PhrasingContent, Text } from 'mdast';

const TOKEN = /\{\{side:([^{}\s]+)\}\}/g;

/**
 * Remark plugin: `{{side:ID}}` in text becomes an inline node rendered as
 * `<sup class="side-ref" data-side="ID">N</sup>`, N being `numbers[ID]` (or `•` when unknown).
 * Code and math are left alone (their content is not a text node).
 */
export function remarkSide(options: { numbers?: Record<string, number> } = {}) {
  const numbers = options.numbers ?? {};
  const refNode = (id: string) => ({
    type: 'sideRef',
    data: {
      hName: 'sup',
      hProperties: { className: ['side-ref'], dataSide: id },
      hChildren: [{ type: 'text', value: String(numbers[id] ?? '•') }],
    },
  }) as unknown as PhrasingContent;

  const split = (t: Text): PhrasingContent[] | null => {
    if (!t.value.includes('{{side:')) return null;
    const out: PhrasingContent[] = [];
    let last = 0;
    for (const m of t.value.matchAll(TOKEN)) {
      if (m.index > last) out.push({ type: 'text', value: t.value.slice(last, m.index) });
      out.push(refNode(m[1]));
      last = m.index + m[0].length;
    }
    if (last === 0) return null;
    if (last < t.value.length) out.push({ type: 'text', value: t.value.slice(last) });
    return out;
  };

  const walk = (node: Parent) => {
    const next: Parent['children'] = [];
    let changed = false;
    for (const child of node.children) {
      if (child.type === 'text') {
        const parts = split(child);
        if (parts) { next.push(...(parts as Parent['children'])); changed = true; continue; }
      } else if ('children' in child) {
        walk(child as Parent);
      }
      next.push(child);
    }
    if (changed) node.children = next;
  };

  return (tree: Root) => { walk(tree); };
}
