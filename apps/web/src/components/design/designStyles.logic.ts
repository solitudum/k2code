import { COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS } from "@t3tools/contracts/composerContext";

export interface CssVariable {
  readonly name: string;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

const VARIABLE_NAME = /(--[\w-]+)\s*:\s*/g;
const COMMENT = /\/\*[\s\S]*?\*\//g;

// Blanking comments keeps every offset in place while hiding declarations inside them.
const blankComments = (css: string) =>
  css.replace(COMMENT, (comment) => " ".repeat(comment.length));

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
  const variables: CssVariable[] = [];
  const scanned = blankComments(css);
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

export interface CssVariableChange {
  readonly name: string;
  /** The enclosing selectors and at-rules, outermost first, such as `@media (…) :root`. */
  readonly scope: string;
  readonly before: string | null;
  readonly after: string | null;
}

function scopedVariables(css: string) {
  const scanned = blankComments(css);
  const scopes: string[] = [];
  let prelude = 0;
  let cursor = 0;
  let quote: string | null = null;
  return cssVariables(css).map((variable) => {
    for (; cursor < variable.start; cursor++) {
      const char = scanned[cursor];
      if (char === "\\") cursor++;
      else if (quote !== null) {
        if (char === quote || char === "\n") quote = null;
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "{" || char === "}" || char === ";") {
        if (char === "{") scopes.push(scanned.slice(prelude, cursor).trim().replace(/\s+/g, " "));
        else if (char === "}") scopes.pop();
        prelude = cursor + 1;
      }
    }
    return { name: variable.name, scope: scopes.join(" "), value: variable.value };
  });
}

/** Variables added, removed or changed between two CSS sources, matched by name within each scope. */
export function diffCssVariables(
  beforeCss: string,
  afterCss: string,
): ReadonlyArray<CssVariableChange> {
  const group = (css: string) => {
    const byKey = new Map<string, { name: string; scope: string; values: string[] }>();
    for (const { name, scope, value } of scopedVariables(css)) {
      const key = `${scope}\u0000${name}`;
      const entry = byKey.get(key);
      if (entry) entry.values.push(value);
      else byKey.set(key, { name, scope, values: [value] });
    }
    return byKey;
  };
  const before = group(beforeCss);
  const after = group(afterCss);
  const changes: CssVariableChange[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const { name, scope } = (before.get(key) ?? after.get(key))!;
    const previous = before.get(key)?.values ?? [];
    const next = after.get(key)?.values ?? [];
    for (let index = 0; index < Math.max(previous.length, next.length); index++) {
      const oldValue = previous[index] ?? null;
      const newValue = next[index] ?? null;
      if (oldValue !== newValue) changes.push({ name, scope, before: oldValue, after: newValue });
    }
  }
  return changes;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function changeLine(change: CssVariableChange): string {
  const label = change.scope === "" ? change.name : `${change.name} (${clip(change.scope, 80)})`;
  const value = (text: string | null, missing: string) =>
    text === null ? missing : clip(text, 120);
  return `- ${label}: ${value(change.before, "(added)")} → ${value(change.after, "(removed)")}`;
}

// Read by the agent, so it stays English.
export function styleSyncCodeRequest(input: {
  readonly name: string;
  readonly revision: number;
  readonly changes: ReadonlyArray<CssVariableChange>;
}): string {
  const header = `Update the project's design tokens to match shared style set "${input.name}" (revision ${input.revision}).`;
  if (input.changes.length === 0) {
    return [
      header,
      `Read style set "${input.name}" with design_read and update any matching tokens in the project's stylesheets, Tailwind theme, or token files.`,
    ].join(" ");
  }
  const footer = `Read style set "${input.name}" with design_read if you need more context, and update the matching tokens in the project.`;
  const lines = [header, "Changed variables:"];
  // Leaves room for the footer and the "…and N more" line within the composer's comment limit.
  let budget = COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS - header.length - footer.length - 120;
  let listed = 0;
  for (const change of input.changes) {
    const line = changeLine(change);
    if (line.length + 1 > budget) break;
    budget -= line.length + 1;
    lines.push(line);
    listed++;
  }
  if (listed < input.changes.length) {
    lines.push(`- …and ${input.changes.length - listed} more; read the set for the rest.`);
  }
  return [...lines, footer].join("\n");
}

// Read by the agent, so it stays English.
export function importStylesFromCodeRequest(existingSetName?: string): string {
  const target =
    existingSetName === undefined
      ? "create a shared style set with design_shared"
      : `update shared style set "${existingSetName}" (or create a new one if appropriate) with design_shared`;
  return [
    `Read this project's design tokens (CSS custom properties, Tailwind theme, or platform token files) and ${target}.`,
    "Put the project's colors, typography, radii and spacing in CSS variables, and add any shared icons as SVG symbols.",
    "If there is no project or no token files yet, ask me which styles to use.",
  ].join(" ");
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
