import {
  DESIGN_BRIDGE_TAG,
  DESIGN_STYLE_PROPERTIES,
  DesignEditStyleInput,
  type DesignStyleChange,
} from "@t3tools/contracts/design";
import * as Schema from "effect/Schema";
import {
  type DefaultTreeAdapterTypes,
  defaultTreeAdapter,
  html as htmlSpec,
  parse,
  parseFragment,
  serialize,
} from "parse5";

import type { SharedDesign } from "./DesignStore.ts";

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

const isStyleChanges = Schema.is(DesignEditStyleInput.fields.changes);

/** The attribute's declarations, without its comments. */
function* styleDeclarations(style: string) {
  let declaration = "";
  let depth = 0;
  let quote = "";
  for (let i = 0; i < style.length; i++) {
    const char = style[i];
    if (!quote && char === "/" && style[i + 1] === "*") {
      const close = style.indexOf("*/", i + 2);
      i = close === -1 ? style.length : close + 1;
      continue;
    }
    if (char === "\\") {
      declaration += style.slice(i, i + 2);
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && depth > 0) {
      depth--;
    } else if (char === ";" && depth === 0) {
      yield declaration;
      declaration = "";
      continue;
    }
    declaration += char;
  }
  yield declaration;
}

export const replaceElementStyle = (
  source: string,
  elementId: string,
  changes: ReadonlyArray<DesignStyleChange>,
): TextEditResult => {
  const element = sourceElements(parseSource(source))[Number(elementId)];
  if (element === undefined) return { ok: false, problem: "That element is no longer there." };
  const location = element.sourceCodeLocation;
  if (
    !location?.startTag ||
    element.tagName === "html" ||
    element.tagName === "head" ||
    NOT_TEXT_TAGS.has(element.tagName) ||
    insideHead(element)
  ) {
    return { ok: false, problem: "This element cannot be styled in place." };
  }
  if (!isStyleChanges(changes)) {
    return { ok: false, problem: "The requested style changes are invalid." };
  }

  const style = element.attrs.find((attr) => attr.name === "style")?.value ?? "";
  const replaced = new Set<string>(changes.map((change) => change.property));
  const declarations: string[] = [];
  for (const declaration of styleDeclarations(style)) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const property = declaration.slice(0, colon).trim();
    if (!replaced.has(property.toLowerCase())) {
      declarations.push(`${property}: ${declaration.slice(colon + 1).trim()}`);
    }
  }
  for (const { property, value } of changes) {
    if (value !== null) declarations.push(`${property}: ${value}`);
  }

  const styleLocation = location.attrs?.style;
  const start =
    styleLocation?.startOffset ?? location.startTag.startOffset + 1 + element.tagName.length;
  const end = styleLocation?.endOffset ?? start;
  const escaped = declarations.join("; ").replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const attribute = escaped ? `${styleLocation ? "" : " "}style="${escaped}"` : "";
  return { ok: true, source: source.slice(0, start) + attribute + source.slice(end) };
};

const findChild = (node: ParentNode, tagName: string) =>
  node.childNodes.find((child): child is Element => isElement(child) && child.tagName === tagName);

// In an SVG context parse5 also assigns the SVG namespace to unknown tags.
const STATIC_SVG = new Set(
  (
    "symbol defs svg g title desc path rect circle ellipse line polyline polygon text tspan textPath " +
    "use image clipPath mask marker pattern linearGradient radialGradient stop filter feBlend " +
    "feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting " +
    "feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR " +
    "feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight " +
    "feSpecularLighting feSpotLight feTile feTurbulence"
  ).split(" "),
);

const isStaticSvg = (node: Node): boolean => {
  if (!isElement(node)) return node.nodeName === "#text" || node.nodeName === "#comment";
  return (
    node.namespaceURI === htmlSpec.NS.SVG &&
    STATIC_SVG.has(node.tagName) &&
    node.attrs.every(
      ({ name, value }) =>
        !name.startsWith("on") &&
        !name.startsWith("data-k2-") &&
        (name !== "href" || /^(?:#|https:|data:image\/)/i.test(value.trim())),
    ) &&
    node.childNodes.every(isStaticSvg)
  );
};

const parseSymbols = (svg: string) => {
  const fragment = parseFragment(
    `<svg data-k2-shared aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${svg}</svg>`,
  );
  const root = findChild(fragment, "svg");
  if (fragment.childNodes.length !== 1 || !root) return undefined;
  const valid = root.childNodes.every((child) =>
    isElement(child)
      ? (child.tagName === "symbol" || child.tagName === "defs") && isStaticSvg(child)
      : child.nodeName === "#comment" ||
        (defaultTreeAdapter.isTextNode(child) && !child.value.trim()),
  );
  return valid ? root : undefined;
};

export const sharedDesignProblem = ({ css, svg }: SharedDesign) => {
  if (/<\/style/i.test(css)) return "Shared CSS must not contain </style.";
  if (svg && !parseSymbols(svg)) {
    return "Shared SVG must contain only static <symbol> or <defs> elements without scripts or event handlers.";
  }
  return undefined;
};

const prepend = (parent: Element, child: Element) => {
  parent.childNodes.unshift(child);
  child.parentNode = parent;
};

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
 * Both downloads and frames include the shared parts. Only frames get the bridge and ids,
 * numbered before injection so they still address the source the agent wrote.
 */
export const serveBoard = (
  source: string,
  frame: { readonly revision: number; readonly nonce: string } | null,
  shared?: SharedDesign,
): string => {
  if (!frame && !shared?.css && !shared?.svg) return source;
  const document = frame ? parseSource(source) : parse(source);
  if (frame) {
    sourceElements(document).forEach((element, index) => {
      element.attrs = element.attrs.filter((attribute) => !attribute.name.startsWith("data-k2-"));
      element.attrs.push({ name: ID_ATTRIBUTE, value: String(index) });
      if (isTextElement(element)) element.attrs.push({ name: TEXT_ATTRIBUTE, value: "" });
    });
    // A page's own refresh or policy directive could navigate the frame or block the bridge.
    removeMetaDirectives(document);
  }
  const root = findChild(document, "html");
  const head = root === undefined ? undefined : findChild(root, "head");
  const body = root === undefined ? undefined : findChild(root, "body");
  if (head && shared?.css) {
    const style = defaultTreeAdapter.createElement("style", htmlSpec.NS.HTML, [
      { name: "data-k2-shared", value: "" },
    ]);
    defaultTreeAdapter.insertText(style, shared.css);
    prepend(head, style);
  }
  if (body && shared?.svg) {
    const symbols = parseSymbols(shared.svg);
    if (symbols) prepend(body, symbols);
  }
  if (body && frame) appendScript(body, frame.nonce, bridgeScript(frame.revision));
  const served = serialize(document);
  return document.mode === htmlSpec.DOCUMENT_MODE.NO_QUIRKS ? served : `<!DOCTYPE html>${served}`;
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
  const PROPERTIES = ${JSON.stringify(DESIGN_STYLE_PROPERTIES)};
  const SAFE_VALUE = /^[\\w\\s#(),.%+-]{1,64}$/;
  const STYLE_KEYS = ["fontWeight", "fontStyle", "textDecorationLine", "textAlign", "fontSize", "color", "backgroundColor"];
  let revision = ${revision};
  const params = new URLSearchParams(location.search);
  const locked = params.has("ro");
  const touch = params.has("touch");
  let hovered = null, selected = null, editing = null, original = "";
  const undos = [], redos = [];
  const post = (message) => parent.postMessage({ [TAG]: 1, revision, ...message }, "*");
  let sizePending = false, lastWidth, lastHeight, lastViewportWidth, lastViewportHeight;
  const queueSize = () => {
    if (sizePending) return;
    sizePending = true;
    requestAnimationFrame(() => {
      sizePending = false;
      const { scrollWidth: width, scrollHeight: height, clientWidth: viewportWidth, clientHeight: viewportHeight } = document.documentElement;
      // The canvas growing this frame to the reported height must not be measured again: 100vh content would grow with it.
      const grownByCanvas = viewportWidth === lastViewportWidth && viewportHeight !== lastViewportHeight;
      const unchanged = width === lastWidth && height === lastHeight && viewportWidth === lastViewportWidth;
      lastWidth = width;
      lastHeight = height;
      lastViewportWidth = viewportWidth;
      lastViewportHeight = viewportHeight;
      if (!grownByCanvas && !unchanged) post({ type: "size", width, height, viewportWidth });
    });
  };
  addEventListener("load", () => {
    const observer = new ResizeObserver(queueSize);
    observer.observe(document.documentElement);
    observer.observe(document.body);
    queueSize();
  });
  const style = document.createElement("style");
  style.textContent = "[data-k2-hover],[data-k2-selected],[data-k2-editing]{--k2-px:calc(1px / var(--k2-zoom, 1));outline-offset:var(--k2-px)}[data-k2-hover]{outline:var(--k2-px) solid #3b82f6!important}[data-k2-selected]{outline:calc(2 * var(--k2-px)) solid #3b82f6!important}[data-k2-editing]{outline:calc(2 * var(--k2-px)) solid #f59e0b!important;cursor:text}html{overflow:hidden!important}";
  (document.head || document.documentElement).appendChild(style);
  const mark = (element, name, on) => { if (element) on ? element.setAttribute(name, "") : element.removeAttribute(name); };
  const target = (node) => {
    const element = node instanceof Element ? node.closest("[data-k2-id]") : null;
    return element === document.documentElement ? null : element;
  };
  const byId = (id) => document.querySelector('[data-k2-id="' + CSS.escape(id) + '"]');
  const idOf = (element) => element.getAttribute("data-k2-id");
  const describe = (element) => {
    const clone = element.cloneNode(true);
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const name of node.getAttributeNames()) if (name.startsWith("data-k2-")) node.removeAttribute(name);
    }
    const box = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    const style = {};
    for (const key of STYLE_KEYS) style[key] = String(computed[key] || "").slice(0, 64);
    return {
      id: idOf(element),
      tagName: element.tagName.toLowerCase(),
      text: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500),
      html: clone.outerHTML.slice(0, 4000),
      editable: element.hasAttribute("data-k2-text"),
      style,
      rect: { x: box.left, y: box.top, width: box.width, height: box.height },
    };
  };
  const postSelection = (element) => post({ type: "select", element: element ? describe(element) : null, editing: element !== null && element === editing });
  const select = (element, notify) => {
    mark(selected, "data-k2-selected", false);
    selected = element;
    mark(selected, "data-k2-selected", true);
    if (notify) postSelection(element);
  };
  // Each element under the pointer once, topmost first, so a repeated Alt-click walks down the stack.
  const beneath = (x, y) => {
    const stack = [];
    for (const node of document.elementsFromPoint(x, y)) {
      const element = target(node);
      if (element && !stack.includes(element)) stack.push(element);
    }
    return stack.length === 0 ? null : stack[(stack.indexOf(selected) + 1) % stack.length];
  };
  const parentOf = (element) => target(element.parentElement);
  const remember = (entry) => {
    undos.push(entry);
    if (undos.length > 100) undos.shift();
    redos.length = 0;
  };
  const validChanges = (changes) => Array.isArray(changes) && changes.length > 0 && changes.every((change) =>
    change && PROPERTIES.includes(change.property) && (change.value === null || (typeof change.value === "string" && SAFE_VALUE.test(change.value) && change.value.trim() !== "")));
  const inlineStyle = (element, changes) => changes.map(({ property }) => {
    const value = element.style.getPropertyValue(property).trim();
    return { property, value: value === "" ? null : value };
  });
  const applyStyle = (element, changes) => {
    for (const { property, value } of changes) {
      if (value === null) element.style.removeProperty(property);
      else element.style.setProperty(property, value);
    }
    if (element.getAttribute("style") === "") element.removeAttribute("style");
    queueSize();
  };
  const restyle = (element, changes) => {
    const before = inlineStyle(element, changes);
    applyStyle(element, changes);
    // A value written in a form the server refuses can't be restored, so older steps can't be either.
    if (validChanges(before)) remember({ kind: "style", id: idOf(element), before, after: changes });
    else { undos.length = 0; redos.length = 0; }
    post({ type: "style", elementId: idOf(element), changes });
    if (element === selected) select(element, true);
  };
  const retext = (element, text) => {
    element.textContent = text;
    queueSize();
    post({ type: "edit", elementId: idOf(element), text });
  };
  const replay = (entry, undo) => {
    const element = byId(entry.id);
    if (!element) return false;
    if (entry.kind === "text") {
      if (!element.hasAttribute("data-k2-text")) return false;
      retext(element, undo ? entry.before : entry.after);
    } else {
      const changes = undo ? entry.before : entry.after;
      applyStyle(element, changes);
      post({ type: "style", elementId: entry.id, changes });
    }
    select(element, true);
    return true;
  };
  const step = (from, to, undo) => {
    const entry = from.pop();
    if (entry && replay(entry, undo)) to.push(entry);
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
      remember({ kind: "text", id: idOf(element), before: original.replace(/[\\r\\n]+/g, " "), after: text });
      retext(element, text);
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
  // Disabled controls need pointerdown on desktop. Touch gestures only select on a completed tap.
  document.addEventListener(touch ? "click" : "pointerdown", (event) => {
    if (event.button !== 0 || (editing && editing.contains(event.target))) return;
    commit();
    if (event.shiftKey && !touch) {
      post({ type: "pick" });
      return;
    }
    select(event.altKey ? beneath(event.clientX, event.clientY) : target(event.target), true);
  }, true);
  // A Shift-click picks the board, so it must not also extend a text selection across it.
  document.addEventListener("mousedown", (event) => {
    if (!event.shiftKey || editing || touch) return;
    event.preventDefault();
    focus();
  }, true);
  document.addEventListener("click", (event) => event.preventDefault(), true);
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
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && !locked && (key === "z" || key === "y")) {
      event.preventDefault();
      if (key === "y" || event.shiftKey) step(redos, undos, false);
      else step(undos, redos, true);
      return;
    }
    if (event.key === "Escape") select(null, true);
    if (event.key !== "Enter" || command || !selected) return;
    event.preventDefault();
    if (event.shiftKey) select(parentOf(selected) || selected, true);
    else if (!locked && selected.hasAttribute("data-k2-text")) edit(selected);
    else select(selected.querySelector("[data-k2-id]") || selected, true);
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
      const element = typeof data.elementId === "string" ? byId(data.elementId) : null;
      if (!editing) select(element, data.notify === true);
      else if (data.notify === true) postSelection(element);
    }
    if (editing) return;
    if (data.type === "parent" && selected) select(parentOf(selected) || selected, true);
    if (locked) return;
    if (data.type === "style" && typeof data.elementId === "string" && validChanges(data.changes)) {
      const element = byId(data.elementId);
      if (element) restyle(element, data.changes);
    }
    if (data.type === "undo") step(undos, redos, true);
    if (data.type === "redo") step(redos, undos, false);
  });
  post({ type: "ready" });
})();`;
