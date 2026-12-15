import { describe, expect, it } from "vite-plus/test";

import {
  cssVariables,
  diffCssVariables,
  setCssVariable,
  styleSyncCodeRequest,
  svgSymbolIds,
} from "./designStyles.logic";

describe("cssVariables", () => {
  it("edits one declaration in place and skips commented-out ones", () => {
    const css = ":root{/* --old: red; */--brand: #2563eb;--radius:8px}.card{color:var(--brand)}";
    const variables = cssVariables(css);
    expect(variables.map(({ name, value }) => [name, value])).toEqual([
      ["--brand", "#2563eb"],
      ["--radius", "8px"],
    ]);
    expect(setCssVariable(css, variables[1]!, "12px")).toBe(
      ":root{/* --old: red; */--brand: #2563eb;--radius:12px}.card{color:var(--brand)}",
    );
  });

  it.each([
    [":root { --brand: red  ; }", "blue", ":root { --brand: blue  ; }"],
    [":root {\n  --bg: #ffffff\n}", "#000", ":root {\n  --bg: #000\n}"],
    [
      ":root { --bg: #ffffff /* primary */; --fg: #111; }",
      "#000",
      ":root { --bg: #000 /* primary */; --fg: #111; }",
    ],
  ])("preserves whitespace and comments after the value in %s", (css, replacement, expected) => {
    expect(setCssVariable(css, cssVariables(css)[0]!, replacement)).toBe(expected);
  });
});

describe("diffCssVariables", () => {
  it("detects changed, added, removed and theme-duplicated variable edits", () => {
    const before = ':root{--brand:#2563eb;--bg:#ffffff;--old:4px}[data-theme="dark"]{--bg:#0f172a}';
    const after = ':root{--brand:#16a34a;--bg:#fafafa;--new:8px}[data-theme="dark"]{--bg:#0f172a}';
    const changes = diffCssVariables(before, after);
    expect(changes).toEqual([
      { name: "--brand", before: "#2563eb", after: "#16a34a" },
      { name: "--bg", before: "#ffffff", after: "#fafafa" },
      { name: "--old", before: "4px", after: null },
      { name: "--new", before: null, after: "8px" },
    ]);
    const request = styleSyncCodeRequest({ name: "acme", revision: 3, changes });
    expect(request).toContain('"acme" (revision 3)');
    expect(request).toContain("- --brand: #2563eb → #16a34a");
    expect(request).toContain("- --bg: #ffffff → #fafafa");
  });
});

describe("svgSymbolIds", () => {
  it("lists symbol ids in order", () => {
    expect(
      svgSymbolIds(`<symbol viewBox="0 0 24 24" id="i-home"></symbol><defs/><symbol id='i-cart'/>`),
    ).toEqual(["i-home", "i-cart"]);
  });
});
