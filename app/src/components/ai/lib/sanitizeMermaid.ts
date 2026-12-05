/**
 * CONTRACT: sanitizeMermaid(code) -> mermaid source with node labels quoted.
 *
 * Models routinely emit flowchart labels containing characters that mermaid's
 * grammar treats as syntax: a colon (`A[采样: 权重]`), a double quote
 * (`B[按"无遮挡贡献"抽样]`), a slash, parentheses, etc. Unquoted, those abort the
 * whole parse with "Expecting 'SQE'… got 'STR'", so the diagram never renders.
 *
 * Mermaid lets any text be a label when it is wrapped in double quotes, so this
 * pure pre-pass walks the source, finds each node-shape body (`[...]`, `(...)`,
 * `{...}`, `([...])`, `[[...]]`, `((...))`, `{{...}}`, `[(...)]`) that directly
 * follows a node id, and wraps the inner text in quotes — escaping any inner `"`
 * as the HTML entity `#quot;` that mermaid restores in the rendered label.
 *
 * Bodies that are already quoted are left untouched, and shapes are only quoted
 * when they immediately follow an identifier char so edge labels and arrows
 * (`-->|text|`, `A -- text -->`) are not disturbed. Only applied to flowchart /
 * graph diagrams, where this `id[label]` syntax exists.
 */

type Shape = readonly [open: string, close: string];

// Longest openers first so `[[` wins over `[`, `([` over `(`, etc.
const SHAPES: readonly Shape[] = [
  ['[[', ']]'],
  ['[(', ')]'],
  ['((', '))'],
  ['{{', '}}'],
  ['([', '])'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
];

const FLOWCHART_HEADER = /^\s*(?:flowchart|graph)\b/im;

// An identifier char that can precede a node shape (ASCII word chars plus CJK so
// unicode node ids still anchor the shape).
function isIdChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\w一-鿿]/.test(ch);
}

function quoteLabel(inner: string): string {
  return `"${inner.replace(/"/g, '#quot;')}"`;
}

const NEST_PAIR: Record<string, readonly [open: string, close: string]> = {
  ']': ['[', ']'],
  ')': ['(', ')'],
  '}': ['{', '}'],
};

function skipSpaces(code: string, start: number): number {
  let i = start;
  while (i < code.length && (code[i] === ' ' || code[i] === '\t')) i += 1;
  return i;
}

/**
 * If a shape body is already a single double-quoted string (`["..."]`), return
 * the index of its closing shape delimiter so inner brackets like `[0]` inside
 * the quotes do not prematurely close the shape.
 */
function findQuotedShapeClose(code: string, start: number, close: string): number {
  const quoteStart = skipSpaces(code, start);
  if (code[quoteStart] !== '"') return -1;
  const quoteEnd = code.indexOf('"', quoteStart + 1);
  if (quoteEnd === -1) return -1;
  const afterQuote = skipSpaces(code, quoteEnd + 1);
  return code.startsWith(close, afterQuote) ? afterQuote : -1;
}

/**
 * Find the matching closing delimiter for an unquoted shape body, tracking
 * nested single-char delimiters of the same kind (e.g. `DirectionalLights[0]`
 * inside `[...]`, or `(bit 0)` inside `(...)`). Falls back to the first
 * occurrence if nesting is unbalanced.
 */
function findUnquotedShapeClose(code: string, start: number, close: string): number {
  const pair = NEST_PAIR[close[0]];
  if (!pair) return code.indexOf(close, start);
  const [nestOpen, nestClose] = pair;
  let depth = 0;
  for (let j = start; j < code.length; j += 1) {
    if (depth === 0 && code.startsWith(close, j)) return j;
    const ch = code[j];
    if (ch === nestOpen) {
      depth += 1;
    } else if (ch === nestClose && depth > 0) {
      depth -= 1;
    }
  }
  return code.indexOf(close, start);
}

function stripInlineMermaidCommentLine(line: string): string {
  let inQuote = false;
  for (let i = 0; i < line.length - 1; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote || ch !== '%' || line[i + 1] !== '%') continue;

    const before = line.slice(0, i);
    if (!before.trim()) return line;
    return before.trimEnd();
  }
  return line;
}

function stripInlineMermaidComments(code: string): string {
  return code.split('\n').map(stripInlineMermaidCommentLine).join('\n');
}

/**
 * Wrap unquoted flowchart node labels in quotes so special characters (`:`, `"`,
 * `/`, parentheses, …) inside them no longer break mermaid's parser. Non-flowchart
 * diagrams and already-valid sources pass through effectively unchanged.
 */
export function sanitizeMermaid(code: string): string {
  if (!FLOWCHART_HEADER.test(code)) return code;

  code = stripInlineMermaidComments(code);

  let out = '';
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i];

    // Pass through an existing quoted string verbatim so we never double-wrap.
    if (ch === '"') {
      const end = code.indexOf('"', i + 1);
      const stop = end === -1 ? n : end + 1;
      out += code.slice(i, stop);
      i = stop;
      continue;
    }

    if (isIdChar(code[i - 1])) {
      let matched = false;
      for (const [open, close] of SHAPES) {
        if (!code.startsWith(open, i)) continue;
        const contentStart = i + open.length;
        const quotedEnd = findQuotedShapeClose(code, contentStart, close);
        if (quotedEnd !== -1) {
          out += code.slice(i, quotedEnd + close.length);
          i = quotedEnd + close.length;
          matched = true;
          break;
        }
        const end = findUnquotedShapeClose(code, contentStart, close);
        if (end === -1) continue;
        const inner = code.slice(contentStart, end);
        const trimmed = inner.trim();
        // Skip empty bodies; quote everything else.
        const body = trimmed.length === 0 ? inner : quoteLabel(inner);
        out += open + body + close;
        i = end + close.length;
        matched = true;
        break;
      }
      if (matched) continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}
