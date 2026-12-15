export interface CssVariable {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const VARIABLE_NAME = /(--[\w-]+)\s*:\s*/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;

/**
 * Where a declaration value starting at `from` ends: the `;` or `}` outside quotes and brackets.
 * -1 when it never ends or holds a block, so such a value is left to the Code tab.
 */
function valueEnd(css: string, from: number): number {
  let quote: string | null = null;
  let depth = 0;
  for (let index = from; index < css.length; index++) {
    const character = css[index]!;
    if (character === "\\") index++;
    else if (quote !== null) {
      if (character === quote || character === "\n") quote = null;
    } else if (character === '"' || character === "'") quote = character;
    else if (character === "(" || character === "[") depth++;
    else if ((character === ")" || character === "]") && depth > 0) depth--;
    else if (character === "{") return -1;
    else if (character === "}" || (character === ";" && depth === 0)) return index;
  }
  return -1;
}

/** Every custom property declared in the CSS, in source order, with where its value sits. */
export function cssVariables(css: string): ReadonlyArray<CssVariable> {
  // Blanking comments keeps every offset in place while hiding declarations inside them.
  const scanned = css.replace(COMMENT, (comment) => " ".repeat(comment.length));
  const variables: CssVariable[] = [];
  const names = new RegExp(VARIABLE_NAME);
  for (let match = names.exec(scanned); match !== null; match = names.exec(scanned)) {
    const start = names.lastIndex;
    const terminator = valueEnd(scanned, start);
    if (terminator === -1) continue;
    const end = start + scanned.slice(start, terminator).trimEnd().length;
    variables.push({ name: match[1]!, value: css.slice(start, end), start, end });
    names.lastIndex = terminator;
  }
  return variables;
}

/** A value that stays one declaration once written back: no stray `;`, braces or open quotes. */
export function isSelfContainedCssValue(value: string): boolean {
  return value.trim() !== "" && valueEnd(`${value};`, 0) === value.length;
}

export function setCssVariable(css: string, variable: CssVariable, value: string): string {
  return css.slice(0, variable.start) + value + css.slice(variable.end);
}

export function isCssColor(value: string): boolean {
  return value !== "" && !/var\(/i.test(value) && CSS.supports("color", value);
}

export function svgSymbolIds(svg: string): ReadonlyArray<string> {
  return [...svg.matchAll(/<symbol\b[^>]*?\sid\s*=\s*(["'])(.*?)\1/gi)].map((match) => match[2]!);
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

/** A static page of the set's icons, for a frame that runs no scripts. */
export function iconGalleryDocument(css: string, svg: string): string {
  const tiles = svgSymbolIds(svg)
    .map((id) => {
      const safe = escapeHtml(id);
      return `<figure><svg aria-hidden="true"><use href="#${safe}"/></svg><figcaption>${safe}</figcaption></figure>`;
    })
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>${css.replace(/<\/style/gi, "")}</style><style>
html,body{margin:0;background:#fff;color:#18181b;font:11px/1.3 ui-sans-serif,system-ui,sans-serif}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:6px;padding:8px}
figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 4px 8px;border-radius:8px;border:1px solid #e4e4e7}
figure>svg{width:24px;height:24px}
figcaption{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#71717a;font-family:ui-monospace,monospace;font-size:10px}
</style></head><body><svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${svg}</svg><main>${tiles}</main></body></html>`;
}
