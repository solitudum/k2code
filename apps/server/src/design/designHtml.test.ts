import { describe, expect, it } from "@effect/vitest";

import { replaceElementText, serveBoard } from "./designHtml.ts";

const servedId = (served: string, tag: string) =>
  new RegExp(`<${tag}\\b[^>]*\\sdata-k2-id="(\\d+)"`).exec(served)?.[1] ?? "none";

describe("design board HTML", () => {
  it("prepends shared styles and symbols without renumbering the board's own elements", () => {
    const source = '<style>p{color:red}</style><p>Hello</p><svg><use href="#star"/></svg>';
    const shared = {
      css: "p{color:blue}",
      svg: '<defs><symbol id="star" viewBox="0 0 8 8"><path d="M0 0L8 8"/></symbol></defs>',
    };
    const frame = { revision: 2, nonce: "n" };
    const served = serveBoard(source, frame, shared);
    const id = servedId(served, "p");

    expect(served).toContain(
      '<head><style data-k2-shared="">p{color:blue}</style><style data-k2-id="0">',
    );
    expect(served).toContain('<body><svg data-k2-shared="" aria-hidden="true"');
    expect(served).toContain('<defs><symbol id="star" viewBox="0 0 8 8">');
    expect(id).toBe(servedId(serveBoard(source, frame), "p"));
    expect(replaceElementText(source, id, "Hi")).toEqual({
      ok: true,
      source: source.replace("Hello", "Hi"),
    });
  });

  it("patches only the edited text, at the id the served copy gave it", () => {
    const source = [
      "<!doctype html>\r\n<html><head><title>☕ Kahve</title></head>",
      '<body><section class="hero"><p>👋 Merhaba</p>',
      '<h1  style="font: 84px serif">Eski başlık</h1></section></body></html>',
    ].join("\r\n");
    const id = servedId(serveBoard(source, { revision: 1, nonce: "n" }), "h1");

    const result = replaceElementText(source, id, "Fish & <chips>\nline two");

    expect(result).toEqual({
      ok: true,
      source: source.replace("Eski başlık", "Fish &amp; &lt;chips&gt; line two"),
    });
  });

  it("refuses elements that hold more than text, and ids that are gone", () => {
    const source = "<body><div><b>bold</b> text</div><p></p></body>";
    const served = serveBoard(source, { revision: 1, nonce: "n" });

    expect(replaceElementText(source, servedId(served, "div"), "x").ok).toBe(false);
    expect(replaceElementText(source, "99", "x").ok).toBe(false);
    expect(replaceElementText(source, servedId(served, "p"), "x")).toEqual({
      ok: true,
      source: "<body><div><b>bold</b> text</div><p>x</p></body>",
    });
  });

  it("serves a copy without the page's own directives or bridge markers", () => {
    const source = [
      '<html><head><meta http-equiv="refresh" content="0;url=https://example.com">',
      '<meta http-equiv="Content-Security-Policy" content="script-src *"></head>',
      '<body><p data-k2-id="7" data-k2-text>Hi</p></body></html>',
    ].join("");

    const served = serveBoard(source, { revision: 3, nonce: "abc" });

    expect(served).not.toContain("http-equiv");
    expect(served).not.toContain('data-k2-id="7"');
    expect(served.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(served).toContain('<script nonce="abc">');
  });
});
