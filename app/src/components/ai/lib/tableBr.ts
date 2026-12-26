import type { Element, ElementContent, Root, RootContent } from 'hast';

/**
 * `<br>` inside GFM table cells cannot stay literal HTML: react-markdown runs
 * without rehype-raw and turns `raw` nodes into literal text (`<br>`), and turning
 * `<br>` into `\n` before parsing splits the table row. convertInlineHtml swaps
 * table-cell `<br>` for this private-use marker (a plain character that survives
 * table parsing intact), and rehypeTableBreaks turns markers in text nodes into
 * real `<br>` elements. No raw HTML is enabled, so the XSS boundary is unchanged.
 */
export const TABLE_BR_MARK = String.fromCharCode(0xe002);

type HastChild = RootContent | ElementContent;
interface HasChildren {
  children: HastChild[];
}

const BR_ELEMENT: Element = { type: 'element', tagName: 'br', properties: {}, children: [] };

function expandBreakMarks(parent: HasChildren): void {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.type === 'text') {
      if (!child.value.includes(TABLE_BR_MARK)) continue;
      const parts = child.value.split(TABLE_BR_MARK);
      const next: HastChild[] = [];
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) next.push({ ...BR_ELEMENT });
        if (parts[p]) next.push({ type: 'text', value: parts[p] });
      }
      parent.children.splice(i, 1, ...next);
      i += next.length - 1;
      continue;
    }
    if ('children' in child && Array.isArray(child.children)) {
      expandBreakMarks(child as unknown as HasChildren);
    }
  }
}

export function rehypeTableBreaks() {
  return (tree: Root) => {
    expandBreakMarks(tree);
  };
}
