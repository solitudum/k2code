import type { DesignElementStyle, DesignStyleChange } from "@t3tools/contracts/design";

const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 96];

export type TextAlign = "left" | "center" | "right";

export interface DesignFormatState {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly align: TextAlign | null;
  readonly fontSize: number | null;
}

const decorationsOf = (style: DesignElementStyle) =>
  style.textDecorationLine.split(/\s+/).filter((line) => line !== "" && line !== "none");

const alignOf = (value: string): TextAlign | null => {
  if (value === "left" || value === "start") return "left";
  if (value === "right" || value === "end") return "right";
  if (value === "center" || value === "-webkit-center") return "center";
  return null;
};

export function designFormatState(style: DesignElementStyle): DesignFormatState {
  const weight = style.fontWeight === "bold" ? 700 : Number(style.fontWeight);
  const fontSize = Number.parseFloat(style.fontSize);
  return {
    bold: weight >= 600,
    italic: style.fontStyle === "italic" || style.fontStyle.startsWith("oblique"),
    underline: decorationsOf(style).includes("underline"),
    align: alignOf(style.textAlign),
    fontSize: Number.isFinite(fontSize) ? Math.round(fontSize) : null,
  };
}

export const toggleBold = (state: DesignFormatState): DesignStyleChange => ({
  property: "font-weight",
  value: state.bold ? "400" : "700",
});

export const toggleItalic = (state: DesignFormatState): DesignStyleChange => ({
  property: "font-style",
  value: state.italic ? "normal" : "italic",
});

export function toggleUnderline(style: DesignElementStyle): DesignStyleChange {
  const lines = decorationsOf(style);
  const next = lines.includes("underline")
    ? lines.filter((line) => line !== "underline")
    : [...lines, "underline"];
  return { property: "text-decoration-line", value: next.length === 0 ? "none" : next.join(" ") };
}

/** The next size on a type scale above or below `size`, or null at either end. */
export function stepFontSize(size: number, direction: 1 | -1): number | null {
  const next =
    direction === 1
      ? FONT_SIZES.find((candidate) => candidate > size)
      : FONT_SIZES.findLast((candidate) => candidate < size);
  return next ?? null;
}

let colorProbe: CanvasRenderingContext2D | null | undefined;

/** A computed CSS color as `#rrggbb`, or null when it is transparent or can't be read. */
export function cssColorToHex(value: string): string | null {
  colorProbe ??= document.createElement("canvas").getContext("2d");
  if (colorProbe === null) return null;
  colorProbe.fillStyle = "#000000";
  colorProbe.fillStyle = value;
  const normalized = String(colorProbe.fillStyle);
  if (/^#[0-9a-f]{6}$/i.test(normalized)) return normalized.toLowerCase();
  const match = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(normalized);
  if (match === null || Number(match[4] ?? 1) === 0) return null;
  return `#${[match[1], match[2], match[3]]
    .map((channel) => Number(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}
