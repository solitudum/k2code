import { DESIGN_BRIDGE_TAG } from "@t3tools/contracts";
import {
  type DefaultTreeAdapterTypes,
  defaultTreeAdapter,
  html as htmlSpec,
  parse,
  serialize,
} from "parse5";

type Node = DefaultTreeAdapterTypes.Node;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Element = DefaultTreeAdapterTypes.Element;

const ID_ATTRIBUTE = "data-k2-id";
const TEXT_ATTRIBUTE = "data-k2-text";
const NOT_TEXT_TAGS = new Set(["script", "style", "textarea", "template", "noscript", "iframe"]);

const isElement = (node: Node): node is Element => "tagName" in node;

const hasChildren = (node: Node): node is ParentNode => "childNodes" in node;

/** Elements written in the source, in document order. Tags the parser implies are left out. */
const sourceElements = (root: ParentNode): ReadonlyArray<Element> => {
  const elements: Element[] = [];
  const visit = (node: ParentNode) => {
    for (const child of node.childNodes) {
      if (!isElement(child)) continue;
      if (child.sourceCodeLocation) elements.push(child);
      visit(child);
    }
  };
  visit(root);
  return elements;
};

const insideHead = (element: Element) => {
  for (let node: ParentNode | null = element.parentNode; node;) {
    if (isElement(node) && node.tagName === "head") return true;
    node = "parentNode" in node ? node.parentNode : null;
  }
  return false;
};

/** Text the user may retype in place: an element holding only text, with both tags written out. */
const isTextElement = (element: Element) => {
  const location = element.sourceCodeLocation;
  return (
    location?.startTag !== undefined &&
    location.endTag !== undefined &&
    !NOT_TEXT_TAGS.has(element.tagName) &&
    element.childNodes.every((child) => child.nodeName === "#text") &&
    !insideHead(element)
  );
};

const parseSource = (source: string) => parse(source, { sourceCodeLocationInfo: true });

const escapeText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export type TextEditResult =
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly problem: string };

/** Replaces one text element's contents in the source, leaving every other byte as written. */
export const replaceElementText = (
  source: string,
  elementId: string,
  text: string,
): TextEditResult => {
  const element = sourceElements(parseSource(source))[Number(elementId)];
  if (element === undefined) return { ok: false, problem: "That element is no longer there." };
  const location = element.sourceCodeLocation;
  if (!isTextElement(element) || location?.startTag === undefined || !location.endTag) {
    return { ok: false, problem: "Only an element that holds just text can be edited in place." };
  }
  const replacement = escapeText(text.replace(/[\r\n]+/g, " "));
  return {
    ok: true,
    source:
      source.slice(0, location.startTag.endOffset) +
      replacement +
      source.slice(location.endTag.startOffset),
  };
};

const findChild = (node: ParentNode, tagName: string) =>
  node.childNodes.find((child): child is Element => isElement(child) && child.tagName === tagName);

const appendScript = (parent: Element, nonce: string, code: string) => {
  const script = defaultTreeAdapter.createElement("script", htmlSpec.NS.HTML, [
    { name: "nonce", value: nonce },
  ]);
  defaultTreeAdapter.insertText(script, code);
  defaultTreeAdapter.appendChild(parent, script);
};

const removeMetaDirectives = (node: ParentNode) => {
  node.childNodes = node.childNodes.filter(
    (child) =>
      !(
        isElement(child) &&
        child.tagName === "meta" &&
        child.attrs.some((attribute) => attribute.name === "http-equiv")
      ),
  );
  for (const child of node.childNodes) if (hasChildren(child)) removeMetaDirectives(child);
};

/**
 * The document a canvas frames: the stored source with each element numbered, text elements
 * marked, and the bridge added. The source itself stays as the agent wrote it, so its edits keep
 * matching what it wrote.
 */
export const serveBoard = (
  source: string,
  options: { readonly revision: number; readonly nonce: string },
): string => {
  const document = parseSource(source);
  sourceElements(document).forEach((element, index) => {
    element.attrs = element.attrs.filter((attribute) => !attribute.name.startsWith("data-k2-"));
    element.attrs.push({ name: ID_ATTRIBUTE, value: String(index) });
    if (isTextElement(element)) element.attrs.push({ name: TEXT_ATTRIBUTE, value: "" });
  });
  // A page's own refresh or policy directive could navigate the frame or block the bridge.
  removeMetaDirectives(document);
  const root = findChild(document, "html");
  const body = root === undefined ? undefined : findChild(root, "body");
  if (body !== undefined) appendScript(body, options.nonce, bridgeScript(options.revision));
  const served = serialize(document);
  return document.mode === "no-quirks" ? served : `<!DOCTYPE html>${served}`;
};

/** Only the nonce'd bridge runs, if any; the page's own scripts and handlers do not. */
export const boardContentSecurityPolicy = (nonce: string | null) =>
  [
    nonce === null ? "sandbox" : "sandbox allow-scripts",
    "default-src 'none'",
    nonce === null ? "script-src 'none'" : `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline' https: data:",
    "img-src https: data: blob:",
    "font-src https: data:",
    "media-src https: data:",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");

const bridgeScript = (revision: number) => `(() => {
  const TAG = ${JSON.stringify(DESIGN_BRIDGE_TAG)};
  let revision = ${revision};
  const locked = new URLSearchParams(location.search).has("ro");
  let hovered = null, selected = null, editing = null, original = "";
  const post = (message) => parent.postMessage({ [TAG]: 1, revision, ...message }, "*");
  const style = document.createElement("style");
  style.textContent = "[data-k2-hover],[data-k2-selected],[data-k2-editing]{--k2-px:calc(1px / var(--k2-zoom, 1));outline-offset:var(--k2-px)}[data-k2-hover]{outline:var(--k2-px) solid #3b82f6!important}[data-k2-selected]{outline:calc(2 * var(--k2-px)) solid #3b82f6!important}[data-k2-editing]{outline:calc(2 * var(--k2-px)) solid #f59e0b!important;cursor:text}html{overflow:hidden!important}";
  (document.head || document.documentElement).appendChild(style);
  const mark = (element, name, on) => { if (element) on ? element.setAttribute(name, "") : element.removeAttribute(name); };
  const target = (node) => node instanceof Element ? node.closest("[data-k2-id]") : null;
  const describe = (element) => {
    const clone = element.cloneNode(true);
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const name of node.getAttributeNames()) if (name.startsWith("data-k2-")) node.removeAttribute(name);
    }
    const box = element.getBoundingClientRect();
    return {
      id: element.getAttribute("data-k2-id"),
      tagName: element.tagName.toLowerCase(),
      text: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500),
      html: clone.outerHTML.slice(0, 4000),
      editable: element.hasAttribute("data-k2-text"),
      rect: { x: box.left, y: box.top, width: box.width, height: box.height },
    };
  };
  const select = (element, notify) => {
    mark(selected, "data-k2-selected", false);
    selected = element;
    mark(selected, "data-k2-selected", true);
    if (notify) post({ type: "select", element: element ? describe(element) : null, editing: element !== null && element === editing });
  };
  const finish = () => {
    const element = editing;
    editing = null;
    element.removeAttribute("contenteditable");
    mark(element, "data-k2-editing", false);
    return element;
  };
  const commit = () => {
    if (!editing) return;
    const element = finish();
    const text = (element.textContent || "").replace(/[\\r\\n]+/g, " ");
    if (text !== original) {
      element.textContent = text;
      post({ type: "edit", elementId: element.getAttribute("data-k2-id"), text });
    }
    select(element, true);
  };
  const cancel = () => {
    if (!editing) return;
    const element = finish();
    element.textContent = original;
    select(element, true);
  };
  const edit = (element) => {
    commit();
    editing = element;
    original = element.textContent || "";
    select(element, true);
    mark(element, "data-k2-editing", true);
    element.setAttribute("contenteditable", "plaintext-only");
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };
  document.addEventListener("pointerover", (event) => {
    const element = editing ? null : target(event.target);
    if (element === hovered) return;
    mark(hovered, "data-k2-hover", false);
    hovered = element;
    mark(hovered, "data-k2-hover", true);
  });
  document.documentElement.addEventListener("pointerleave", () => {
    mark(hovered, "data-k2-hover", false);
    hovered = null;
  });
  document.addEventListener("click", (event) => {
    event.preventDefault();
    if (editing && editing.contains(event.target)) return;
    commit();
    select(target(event.target), true);
  }, true);
  document.addEventListener("dblclick", (event) => {
    const element = target(event.target);
    if (locked || !element || !element.hasAttribute("data-k2-text")) return;
    event.preventDefault();
    edit(element);
  }, true);
  document.addEventListener("submit", (event) => event.preventDefault(), true);
  document.addEventListener("focusout", (event) => { if (editing && event.target === editing) commit(); }, true);
  document.addEventListener("keydown", (event) => {
    if (editing) {
      if (event.key === "Enter") { event.preventDefault(); commit(); }
      else if (event.key === "Escape") { event.preventDefault(); cancel(); }
      return;
    }
    if (event.key === "Escape") select(null, true);
  }, true);
  addEventListener("wheel", (event) => {
    event.preventDefault();
    post({ type: "wheel", deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, zoom: event.ctrlKey || event.metaKey, clientX: event.clientX, clientY: event.clientY });
  }, { passive: false });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !data || data[TAG] !== 1) return;
    if (data.type === "revision" && Number.isInteger(data.revision)) revision = data.revision;
    if (data.type === "zoom" && data.zoom > 0) document.documentElement.style.setProperty("--k2-zoom", String(data.zoom));
    if (data.type === "select") {
      const element = typeof data.elementId === "string" ? document.querySelector('[data-k2-id="' + CSS.escape(data.elementId) + '"]') : null;
      if (!editing) select(element, false);
    }
  });
  post({ type: "ready" });
})();`;
