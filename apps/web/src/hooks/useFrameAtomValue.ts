import { RegistryContext } from "@effect/atom-react";
import type * as Atom from "effect/reactivity/Atom";
import { use, useSyncExternalStore } from "react";
import { useOwnerWindow } from "../lib/ownerWindow";

const pending = new WeakMap<Window, { frame: number; listeners: Set<() => void> }>();

// React can commit between animation frame callbacks. Notify all readers of a tool
// burst together, without delaying writes or the snapshot read by an unrelated render.
function schedule(view: Window, notify: () => void) {
  const batch = pending.get(view);
  if (batch) {
    batch.listeners.add(notify);
    return;
  }
  const listeners = new Set([notify]);
  const frame = view.requestAnimationFrame(() => {
    pending.delete(view);
    for (const listener of listeners) listener();
  });
  pending.set(view, { frame, listeners });
}

export function useFrameAtomValue<A>(atom: Atom.Atom<A>): A {
  const registry = use(RegistryContext);
  const view = useOwnerWindow();
  const subscribe = (notify: () => void) => {
    const unsubscribe = registry.subscribe(atom, () => schedule(view, notify));
    return () => {
      unsubscribe();
      const batch = pending.get(view);
      if (batch?.listeners.delete(notify) && batch.listeners.size === 0) {
        view.cancelAnimationFrame(batch.frame);
        pending.delete(view);
      }
    };
  };
  const read = () => registry.get(atom);
  return useSyncExternalStore(subscribe, read, read);
}
