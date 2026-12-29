import { resolveCodexArtifactTemplate } from "./codexArtifactTemplates.ts";
import { blankMarkdownCode } from "./markdownLinks.ts";

const DIRECTIVE = /^::([a-z][a-z0-9-]*)\{([^\r\n]*)\}$/gm;

function quotedAttributes(source: string) {
  const attribute =
    /([a-zA-Z_][\w-]*)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')(?:[ \t]+|$)/y;
  const attributes = new Map<string, string>();
  const text = source.trim();
  while (attribute.lastIndex < text.length) {
    const match = attribute.exec(text);
    if (!match) return null;
    attributes.set(match[1]!, (match[2] ?? match[3]!).replace(/\\(["'\\])/g, "$1"));
  }
  return attributes.size ? attributes : null;
}

export type AssistantSegment =
  | { readonly kind: "markdown"; readonly sourceOffset: number; readonly markdown: string }
  | {
      readonly kind: "status";
      readonly sourceOffset: number;
      readonly name: string;
      readonly title: string;
    };

export function splitAssistantDirectives(
  markdown: string,
  options?: { readonly templateCards: boolean },
): AssistantSegment[] | null {
  if (!markdown.includes("::")) return null;
  let outsideCode: string | undefined;
  let cursor = 0;
  const segments: AssistantSegment[] = [];
  for (const match of markdown.matchAll(DIRECTIVE)) {
    const name = match[1]!;
    const attributes = quotedAttributes(match[2]!);
    if (!attributes) continue;
    if (
      options?.templateCards &&
      name === "artifact-template" &&
      resolveCodexArtifactTemplate(Object.fromEntries(attributes))
    )
      continue;
    const title = [
      attributes.get("title") ?? attributes.get("display_name"),
      attributes.get("body") ?? attributes.get("message") ?? attributes.get("text"),
    ]
      .filter(Boolean)
      .join(" ");
    // Without text to show, an unfamiliar line is more likely prose than a provider directive.
    if (!title && name !== "browser-complete") continue;
    outsideCode ??= blankMarkdownCode(markdown);
    if (outsideCode[match.index] !== ":") continue;

    if (match.index > cursor) {
      segments.push({
        kind: "markdown",
        sourceOffset: cursor,
        markdown: markdown.slice(cursor, match.index),
      });
    }
    segments.push({ kind: "status", sourceOffset: match.index, name, title });
    cursor = match.index + match[0].length;
  }
  if (!cursor) return null;
  if (cursor < markdown.length) {
    segments.push({ kind: "markdown", sourceOffset: cursor, markdown: markdown.slice(cursor) });
  }
  return segments;
}

export function assistantDirectiveLabel(name: string, browserLabel: string) {
  return name === "browser-complete"
    ? browserLabel
    : name[0]!.toUpperCase() + name.slice(1).replaceAll("-", " ");
}

export function assistantTextForExport(
  markdown: string,
  browserLabel = "Browser task finished",
): string {
  const segments = splitAssistantDirectives(markdown);
  if (!segments) return markdown;
  return segments
    .map((segment) => {
      if (segment.kind === "markdown") return segment.markdown;
      const label = assistantDirectiveLabel(segment.name, browserLabel);
      return segment.title ? `${label}: ${segment.title}` : label;
    })
    .join("");
}
