import {
  HandsFreeController,
  handsFreeCopy,
  handsFreePermissionAtom,
  handsFreeThread,
  voiceInputBlocksSubmission,
} from "@t3tools/client-runtime/voice-input";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { HeadphonesIcon, MicIcon, PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { registerCommands } from "../../shortcuts/dispatcher";
import { readAloudController } from "../../speech/readAloud";
import type { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { environmentSession } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";

const controller = new HandsFreeController();
const permissions = Atom.family((environmentId: ScopedThreadRef["environmentId"]) =>
  handsFreePermissionAtom(environmentSession.sessionStateAtom(environmentId)),
);
const error = (title: string) => toastManager.add({ type: "error", title });

export function useHandsFree(input: {
  ref: ScopedThreadRef;
  enabled: boolean;
  backgroundThread: boolean;
  speechInput: ReturnType<typeof useEnvironmentSpeechInput>;
}) {
  const view = useOwnerWindow();
  const { session, createTarget } = input.speechInput;
  const readAloud = useClientSettings((settings) => settings.readAloud);
  const permissionAtom = permissions(input.ref.environmentId);
  const canOperate = useAtomValue(permissionAtom);
  const ownerKey = scopedThreadKey(input.ref);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const phase = snapshot?.ownerKey === ownerKey ? snapshot.phase : null;
  const enabled = input.enabled && canOperate;
  const available = enabled && input.speechInput.available && !input.speechInput.busyElsewhere;
  const toggle = useStableCallback(() => {
    if (controller.getSnapshot()?.ownerKey === ownerKey) return controller.stop();
    if (!enabled || !session || readAloud.provider === "off") {
      error(m(handsFreeCopy.setup));
      return;
    }
    if (voiceInputBlocksSubmission(session.state)) return;
    const recordingKey = `hands-free:${ownerKey}`;
    const context = createTarget().readContext;
    controller.start({
      ownerKey,
      resolve: m,
      settings: () => getClientSettings().handsFree,
      readAloud,
      player: readAloudController,
      uuid: randomUUID,
      error,
      foreground: () => !view.document.hidden && view.document.hasFocus(),
      thread: handsFreeThread(
        appAtomRegistry,
        threadEnvironment,
        input.ref,
        environmentThreadDetails,
        permissionAtom,
        "web",
      ),
      capture: (target) =>
        session.start({
          ...target,
          handsFree: target,
          persistent: false,
          open: null,
          label: null,
          readContext: () => ({ ...context(), cleanup: false }),
        }),
      finish: () => (session.ownerKey === recordingKey ? session.stop() : Promise.resolve()),
      cancel: () => {
        if (session.ownerKey === recordingKey) session.cancel();
      },
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ends capture and playback before this thread or its voice destination leaves the foreground.
  useLayoutEffect(() => {
    if (!enabled || !session || readAloud.provider === "off") return;
    return () => {
      if (controller.getSnapshot()?.ownerKey === ownerKey) controller.stop();
    };
  }, [enabled, ownerKey, session, readAloud.provider]);
  const active = phase !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Watch the active window, microphone grant and audio device list only for the session.
  useEffect(() => {
    if (!active || !session) return;
    const { document, navigator } = view;
    const stop = controller.stop;
    const abort = new AbortController();
    const { signal } = abort;
    view.addEventListener("blur", stop, { signal });
    view.addEventListener("pagehide", stop, { signal });
    document.addEventListener("visibilitychange", stop, { signal });
    document.addEventListener("play", stop, { capture: true, signal });
    navigator.mediaDevices?.addEventListener("devicechange", stop, { signal });
    void navigator.permissions
      ?.query({ name: "microphone" })
      .then((permission) => {
        if (signal.aborted) return;
        if (permission.state === "denied") return stop();
        permission.addEventListener(
          "change",
          () => {
            if (permission.state !== "granted") stop();
          },
          { signal },
        );
      })
      .catch(() => {});
    const unsubscribe = session.subscribe(() => {
      if (
        session.ownerKey !== `hands-free:${ownerKey}` &&
        voiceInputBlocksSubmission(session.state)
      )
        stop();
    });
    return () => {
      abort.abort();
      unsubscribe();
    };
  }, [active, session, view, ownerKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers the active composer's shortcut in its own window.
  useEffect(() => {
    if (!enabled || input.backgroundThread) return;
    return registerCommands(
      {
        "composer.handsFree": (event) => {
          event.preventDefault();
          if (!event.repeat) toggle();
        },
      },
      { view },
    );
  }, [enabled, input.backgroundThread, view, toggle]);
  return { available, phase, toggle };
}

export function HandsFreeStart({ onClick }: { onClick: () => void }) {
  const resolve = useMessages();
  const label = resolve(handsFreeCopy.start);
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <HeadphonesIcon />
    </Button>
  );
}

export function HandsFreeBar({
  phase,
}: {
  phase: NonNullable<ReturnType<typeof controller.getSnapshot>>["phase"];
}) {
  const resolve = useMessages();
  const paused = phase === "paused";
  const listening = phase === "listening" || phase === "decision" || phase === "confirmation";
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root role="toolbar" aria-label={resolve(handsFreeCopy.name)}>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>{listening ? <MicIcon /> : <HeadphonesIcon />}</ComposerBanner.Icon>
          <ComposerBanner.Content role="status">
            {resolve(handsFreeCopy[phase])}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={paused ? controller.resume : controller.pause}
            >
              {paused ? <PlayIcon /> : <PauseIcon />}
              {resolve(paused ? handsFreeCopy.resume : handsFreeCopy.pause)}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={resolve(handsFreeCopy.stop)}
              title={resolve(handsFreeCopy.stop)}
              onClick={controller.stop}
            >
              <SquareIcon />
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
