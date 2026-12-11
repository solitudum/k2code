import type { DesignBoard } from "@t3tools/contracts";

export const LOADED_MESSAGE = "k2-design-board-loaded";

/**
 * A page that frames the board like the web canvas does: sandboxed, at its own size, scaled to
 * the view's width. A cover over the frame keeps taps from selecting what the phone can't edit.
 */
export function boardPageHtml(
  board: Pick<DesignBoard, "width" | "height">,
  src: string,
  zoomable: boolean,
) {
  const viewport = zoomable
    ? "width=device-width,initial-scale=1,maximum-scale=5"
    : "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no";
  const script = `(() => {
  const W = ${board.width}, H = ${board.height};
  const box = document.getElementById("board");
  const fit = () => {
    // The layout width; WebKit's innerWidth shrinks as the page is pinch-zoomed.
    const scale = Math.min(1, document.documentElement.clientWidth / W);
    box.style.width = W * scale + "px";
    box.style.height = H * scale + "px";
    for (const frame of box.querySelectorAll("iframe")) frame.style.transform = "scale(" + scale + ")";
  };
  window.k2Show = (src) => {
    const previous = [...box.querySelectorAll("iframe")];
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.style.width = W + "px";
    frame.style.height = H + "px";
    if (previous.length > 0) frame.style.visibility = "hidden";
    frame.onload = () => {
      for (const old of previous) old.remove();
      frame.style.visibility = "";
      window.ReactNativeWebView.postMessage(${JSON.stringify(LOADED_MESSAGE)});
    };
    frame.src = src;
    box.appendChild(frame);
    fit();
  };
  addEventListener("resize", fit);
  window.k2Show(${JSON.stringify(src).replaceAll("<", "\\u003c")});
})();`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="${viewport}"><style>html,body{margin:0;background:transparent;-webkit-user-select:none;user-select:none}body{padding:${zoomable ? "16px 0" : "0"}}#board{position:relative;overflow:hidden;margin:0 auto;background:#fff}#board iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;background:#fff}#board::after{content:"";position:absolute;inset:0;z-index:1}</style></head><body><div id="board"></div><script>${script}</script></body></html>`;
}

export function boardSource(url: string, revision: number) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}r=${revision}&ro=1`;
}
