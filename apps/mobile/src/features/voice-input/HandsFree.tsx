import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  HandsFreeController,
  handsFreeCopy,
  handsFreePermissionAtom,
  handsFreeThread,
  voiceInputBlocksSubmission,
} from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_HANDS_FREE_SETTINGS,
  DEFAULT_READ_ALOUD_SETTINGS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import { useMessages } from "gt-react-native";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { AppState, Pressable, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentSession } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { readAloudController } from "../read-aloud/playback";
import { voiceRouteAtom } from "./voiceDestination";
import type { VoiceInputSession } from "./voiceInputSession";

const controller = new HandsFreeController();
const permissions = Atom.family((environmentId: EnvironmentId) =>
  handsFreePermissionAtom(environmentSession.sessionStateAtom(environmentId)),
);
const native = requireOptionalNativeModule<{
  addListener(event: "onAudioRouteLost", listener: () => void): { remove(): void };
  isDeviceUnlocked?(): boolean;
}>("T3VoiceTranscription");

export function useHandsFree(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  session: VoiceInputSession,
  enabled: boolean,
) {
  const ref = scopeThreadRef(environmentId, threadId);
  const ownerKey = scopedThreadKey(ref);
  const focused = useIsFocused();
  const permissionAtom = permissions(environmentId);
  const permitted = useAtomValue(permissionAtom);
  const available = enabled && focused && permitted && !!native?.isDeviceUnlocked;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const phase = state?.ownerKey === ownerKey ? state.phase : null;
  const active = phase !== null;
  const key = `hands-free:${ownerKey}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The microphone and speaker belong to the focused thread and the selected audio route.
  useLayoutEffect(() => {
    if (!active) return;
    if (!available) {
      controller.stop();
      return;
    }
    session.setOwnerFocused(key, true);
    const route = native?.addListener("onAudioRouteLost", controller.stop);
    const appState = AppState.addEventListener("change", (next) => {
      if (next !== "active") controller.stop();
    });
    const unwatch = appAtomRegistry.subscribe(voiceRouteAtom, controller.stop);
    const unsubscribe = session.subscribe(() => {
      if (session.ownerKey !== key && voiceInputBlocksSubmission(session.controller.currentState))
        controller.stop();
    });
    return () => {
      appState.remove();
      route?.remove();
      unwatch();
      unsubscribe();
      if (controller.getSnapshot()?.ownerKey === ownerKey) controller.stop();
      session.setOwnerFocused(key, false);
    };
  }, [active, available, key, ownerKey, session]);
  const start = () => {
    if (!available || voiceInputBlocksSubmission(session.controller.currentState)) return;
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(preferences)) return;
    const route = appAtomRegistry.get(voiceRouteAtom);
    controller.start({
      ownerKey,
      resolve: m,
      settings: () => {
        const current = appAtomRegistry.get(mobilePreferencesAtom);
        return (
          (AsyncResult.isSuccess(current) && current.value.handsFree) || DEFAULT_HANDS_FREE_SETTINGS
        );
      },
      readAloud: preferences.value.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS,
      player: readAloudController,
      uuid: uuidv4,
      error: (message) => Dialog.alert(message),
      foreground: () =>
        AppState.currentState === "active" &&
        native?.isDeviceUnlocked?.() === true &&
        appAtomRegistry.get(voiceRouteAtom) === route,
      thread: handsFreeThread(
        appAtomRegistry,
        threadEnvironment,
        ref,
        environmentThreadDetails,
        permissionAtom,
        "mobile",
      ),
      capture: (target) => session.start({ ...target, handsFree: target }),
      finish: () => (session.ownerKey === key ? session.controller.stop() : Promise.resolve()),
      cancel: () => session.cancel(key),
    });
  };
  return { phase, start: available && !active ? start : undefined };
}

export function HandsFreeBar({
  phase,
}: {
  phase: NonNullable<ReturnType<typeof controller.getSnapshot>>["phase"];
}) {
  const resolve = useMessages();
  const paused = phase === "paused";
  return (
    <View className="mx-3 mb-2 flex-row items-center gap-2 rounded-2xl bg-grouped-card px-3">
      <AppText
        accessibilityLiveRegion="polite"
        className="flex-1 text-sm font-medium text-foreground"
      >
        {resolve(handsFreeCopy[phase])}
      </AppText>
      <Pressable
        accessibilityRole="button"
        className="min-h-11 justify-center px-2"
        onPress={paused ? controller.resume : controller.pause}
      >
        <AppText className="text-sm text-primary">
          {resolve(paused ? handsFreeCopy.resume : handsFreeCopy.pause)}
        </AppText>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={resolve(handsFreeCopy.stop)}
        className="min-h-11 justify-center px-2"
        onPress={controller.stop}
      >
        <AppText className="text-sm text-danger">{resolve(handsFreeCopy.stopButton)}</AppText>
      </Pressable>
    </View>
  );
}
