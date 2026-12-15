export interface CssVariable {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const VARIABLE = /(--[\w-]+)\s*:\s*([^;{}]*?)\s*(?=[;}])/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;

/** Every custom property declared in the CSS, in source order, with where its value sits. */
export function cssVariables(css: string): ReadonlyArray<CssVariable> {
  // Blanking comments keeps every offset in place while hiding declarations inside them.
  const scanned = css.replace(COMMENT, (comment) => " ".repeat(comment.length));
  const variables: CssVariable[] = [];
  for (const match of scanned.matchAll(VARIABLE)) {
    const [, name = "", value = ""] = match;
    const start = match.index + match[0].length - value.length;
    variables.push({ name, value, start, end: start + value.length });
  }
  return variables;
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
