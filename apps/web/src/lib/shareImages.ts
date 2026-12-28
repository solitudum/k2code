export interface SharePosition {
  readonly x: number;
  readonly y: number;
}

/** Whether this client can hand PNG files to the system's share menu. */
export function canShareImages(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.desktopBridge?.shareImages === "function") return true;
  // Absent in Firefox, on insecure origins and in Electron.
  if (typeof navigator.canShare !== "function") return false;
  return navigator.canShare({ files: [new File([], "image.png", { type: "image/png" })] });
}

/** `position` places the desktop menu; a browser places its own share sheet. */
export async function shareImages(
  files: ReadonlyArray<File>,
  position: SharePosition,
): Promise<void> {
  const desktopShare = window.desktopBridge?.shareImages;
  if (desktopShare === undefined) return navigator.share({ files: [...files] });
  const images = await Promise.all(
    files.map(async (file) => ({
      name: file.name,
      png: new Uint8Array(await file.arrayBuffer()),
    })),
  );
  await desktopShare({ images, position });
}

/** What a failed share means for the user, from the errors the Web Share API defines. */
export function shareFailure(cause: unknown): "dismissed" | "needs-click" | "failed" {
  if (!(cause instanceof DOMException)) return "failed";
  if (cause.name === "AbortError") return "dismissed";
  return cause.name === "NotAllowedError" ? "needs-click" : "failed";
}
