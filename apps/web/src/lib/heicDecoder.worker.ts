import { loadHeicDecoder } from "./heicDecoder";

self.addEventListener("message", async (event: MessageEvent<File>) => {
  try {
    const { heicTo } = await loadHeicDecoder();
    const bitmap = await heicTo({ blob: event.data, type: "bitmap" });
    self.postMessage(bitmap, { transfer: [bitmap] });
  } catch {
    self.postMessage(undefined, { transfer: [] });
  }
});
