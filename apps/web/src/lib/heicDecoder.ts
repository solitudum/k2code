// Desktop CSP forbids the JavaScript evaluation used by heic-to/next.
import decoderUrl from "heic-to/csp?url";

// Share the emitted decoder asset across the preview and attachment worker builds.
export function loadHeicDecoder(): Promise<typeof import("heic-to/csp")> {
  return import(/* @vite-ignore */ decoderUrl);
}
