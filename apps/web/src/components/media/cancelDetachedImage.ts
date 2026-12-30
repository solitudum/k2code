// Removing an img from the DOM leaves its download running. React also detaches refs
// without removing the node, so wait until the commit has finished before cancelling.
export function cancelDetachedImage(image: HTMLImageElement | null) {
  if (!image) return;
  return () => {
    if (image.complete) return;
    queueMicrotask(() => {
      if (image.isConnected) return;
      // Chromium never collects a detached image whose src was removed; an empty one it does,
      // but that fires an error the unmounted view must not hear.
      const ignoreCancelled = (event: Event) => {
        if (!image.isConnected && image.getAttribute("src") === "") {
          event.stopImmediatePropagation();
        }
      };
      image.addEventListener("error", ignoreCancelled, { capture: true, once: true });
      image.src = "";
    });
  };
}
