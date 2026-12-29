import { DESIGN_BRIDGE_TAG, type DesignBoard } from "@t3tools/contracts/design";

export const LOADED_MESSAGE = "k2-design-board-loaded";

export const scriptValue = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

const interactionScript = `
  addEventListener("message", ({ source, data }) => {
    if (source === current.contentWindow && data?.[${scriptValue(DESIGN_BRIDGE_TAG)}] === 1)
      send(JSON.stringify(data));
  });
  window.k2Post = (message) => current.contentWindow.postMessage(message, "*");
  window.k2Pins = (pins) => {
    document.getElementById("pins").replaceChildren(...pins.map(({ id, number, x, y }) => {
      const button = document.createElement("button");
      button.textContent = String(number);
      button.style.setProperty("--x", x + "px");
      button.style.setProperty("--y", y + "px");
      button.onclick = () => send(JSON.stringify({ type: "pin", commentId: id }));
      return button;
    }));
  };`;

const pinStyles = `
#pins{position:absolute;inset:0;z-index:1;pointer-events:none}
button{position:absolute;pointer-events:auto;transform:translate(-50%,-50%) scale(var(--inverse));
  --r:calc(14px * var(--inverse));left:clamp(var(--r),var(--x),100% - var(--r));top:clamp(var(--r),var(--y),100% - var(--r));
  width:28px;height:28px;padding:0;border:2px solid white;border-radius:50%;background:#2563eb;
  color:white;font:bold 13px system-ui;box-shadow:0 1px 4px #0005}
button::after{content:"";position:absolute;inset:-10px}`;

export function boardPageHtml(
  board: Pick<DesignBoard, "width" | "height">,
  src: string,
  zoomable: boolean,
) {
  const viewport = zoomable
    ? "width=device-width,initial-scale=1,maximum-scale=5"
    : "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no";
  const script = `(() => {
  const [W, H] = ${scriptValue([board.width, board.height])};
  const box = document.getElementById("box");
  const board = document.getElementById("board");
  board.style.width = W + "px";
  board.style.height = H + "px";
  const send = (data) => window.ReactNativeWebView.postMessage(data);
  let current;
  const fit = () => {
    // WebKit's innerWidth shrinks as the page is pinch-zoomed.
    const scale = Math.min(1, document.documentElement.clientWidth / W);
    box.style.width = W * scale + "px";
    box.style.height = H * scale + "px";
    board.style.transform = "scale(" + scale + ")";
    board.style.setProperty("--inverse", 1 / scale);
  };
  ${zoomable ? interactionScript : ""}
  window.k2Show = (src) => {
    const previous = [...board.querySelectorAll("iframe")];
    const frame = document.createElement("iframe");
    current = frame;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    if (previous.length > 0) frame.style.visibility = "hidden";
    frame.onload = () => {
      if (frame !== current) return;
      for (const old of previous) old.remove();
      frame.style.visibility = "";
      send(${scriptValue(LOADED_MESSAGE)});
    };
    frame.src = src;
    board.appendChild(frame);
  };
  addEventListener("resize", fit);
  fit();
  window.k2Show(${scriptValue(src)});
})();`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="${viewport}"><style>
html,body{margin:0;background:transparent;-webkit-user-select:none;user-select:none}
body{padding:${zoomable ? "16px 0" : "0"}}
#box{overflow:hidden;margin:0 auto;background:#fff}
#board{position:relative;transform-origin:0 0}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff}
${zoomable ? pinStyles : '#board::after{content:"";position:absolute;inset:0;z-index:1}'}
</style></head><body><div id="box"><div id="board"><div id="pins"></div></div></div><script>${script}</script></body></html>`;
}

export function boardSource(url: string, revision: number, zoomable: boolean) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}r=${revision}&ro=1${zoomable ? "&touch=1" : ""}`;
}
