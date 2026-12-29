import { COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS } from "@t3tools/contracts/composerContext";
import { describe, expect, it } from "vite-plus/test";

import {
  cssVariables,
  diffCssVariables,
  isSelfContainedCssValue,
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

  it("keeps a semicolon inside a quoted data URL as part of the value", () => {
    const css = `:root{--logo:url("data:image/png;base64,AAAA");--gap:4px}`;
    const [logo, gap] = cssVariables(css);
    expect(logo?.value).toBe(`url("data:image/png;base64,AAAA")`);
    expect(gap?.value).toBe("4px");
    expect(setCssVariable(css, logo!, "none")).toBe(":root{--logo:none;--gap:4px}");
  });

  it.each([
    [`url("a;b")`, true],
    ["red;", false],
    ["red } a {", false],
    [`url("open`, false],
    ["calc(1px", false],
    ["", false],
  ])("treats %j as a self-contained value: %s", (value, expected) => {
    expect(isSelfContainedCssValue(value)).toBe(expected);
  });
});

describe("diffCssVariables", () => {
  it("detects changed, added, removed and theme-duplicated variable edits", () => {
    const before = ':root{--brand:#2563eb;--bg:#ffffff;--old:4px}[data-theme="dark"]{--bg:#0f172a}';
    const after = ':root{--brand:#16a34a;--bg:#fafafa;--new:8px}[data-theme="dark"]{--bg:#0f172a}';
    const changes = diffCssVariables(before, after);
    expect(changes).toEqual([
      { name: "--brand", scope: ":root", before: "#2563eb", after: "#16a34a" },
      { name: "--bg", scope: ":root", before: "#ffffff", after: "#fafafa" },
      { name: "--old", scope: ":root", before: "4px", after: null },
      { name: "--new", scope: ":root", before: null, after: "8px" },
    ]);
    const request = styleSyncCodeRequest({ name: "acme", revision: 3, changes });
    expect(request).toContain('"acme" (revision 3)');
    expect(request).toContain("- --brand (:root): #2563eb → #16a34a");
    expect(request).toContain("- --bg (:root): #ffffff → #fafafa");
  });

  it("matches a duplicated name by its scope, not its position", () => {
    const before = ":root { --bg: white }\n.dark { --bg: black }";
    expect(diffCssVariables(before, ".dark { --bg: black }")).toEqual([
      { name: "--bg", scope: ":root", before: "white", after: null },
    ]);
    expect(diffCssVariables(before, ".dark { --bg: black }\n:root { --bg: white }")).toEqual([]);
    expect(
      diffCssVariables(
        "@media (prefers-color-scheme: dark) { :root { --bg: black } }",
        "@media (prefers-color-scheme: dark) { :root { --bg: #111 } }",
      ),
    ).toEqual([
      {
        name: "--bg",
        scope: "@media (prefers-color-scheme: dark) :root",
        before: "black",
        after: "#111",
      },
    ]);
  });

  it("reads scopes past braces inside quotes", () => {
    expect(
      diffCssVariables(
        ':root { --open: "{"; --bg: white } [title="}"] { --bg: black }',
        ':root { --open: "{"; --bg: #fff } [title="}"] { --bg: #000 }',
      ),
    ).toEqual([
      { name: "--bg", scope: ":root", before: "white", after: "#fff" },
      { name: "--bg", scope: '[title="}"]', before: "black", after: "#000" },
    ]);
  });

  it("keeps a long token request within the composer comment limit", () => {
    const changes = Array.from({ length: 250 }, (_, index) => ({
      name: `--token-${index}`,
      scope: ':root[data-theme="dark"]',
      before: "#000000",
      after: "#ffffff",
    }));
    const request = styleSyncCodeRequest({ name: "acme", revision: 2, changes });
    expect(request.length).toBeLessThanOrEqual(COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS);
    expect(request).toMatch(/- …and \d+ more; read the set for the rest\./);
    expect(request).toMatch(/with design_read if you need more context/);
  });
});

describe("svgSymbolIds", () => {
  it("lists symbol ids in order", () => {
    expect(
      svgSymbolIds(`<symbol viewBox="0 0 24 24" id="i-home"></symbol><defs/><symbol id='i-cart'/>`),
    ).toEqual(["i-home", "i-cart"]);
  });
});
