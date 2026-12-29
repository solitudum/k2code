import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  HandsFreeController,
  createHandsFreeMcpAtom,
  MICROPHONE_PERMISSION_ERROR,
  handsFreeCopy,
  handsFreePermissionAtom,
  handsFreeStartReason,
  handsFreeSupportedAtom,
  handsFreeThread,
  voiceInputBlocksSubmission,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { DEFAULT_HANDS_FREE_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { requireOptionalNativeModule } from "expo";
import { useMessages } from "gt-react-native";
import { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentShell } from "../../state/shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { readAloudController } from "../read-aloud/playback";
import { observeHandsFreeFocus } from "./voiceRecordingPermission";
import { voiceRouteAtom } from "./voiceDestination";
import type { VoiceInputSession } from "./voiceInputSession";

const controller = new HandsFreeController();
const mcpSignIn = createHandsFreeMcpAtom(serverEnvironment, environmentThreadShells);
const permissions = Atom.family((environmentId: EnvironmentId) =>
  handsFreePermissionAtom(environmentSession.sessionStateAtom(environmentId)),
);
const support = Atom.family((environmentId: EnvironmentId) =>
  handsFreeSupportedAtom(environmentSession.initialConfigValueAtom(environmentId)),
);
const native = requireOptionalNativeModule<{
  addListener(event: "onAudioRouteLost", listener: () => void): { remove(): void };
}>("T3VoiceTranscription");

export function useHandsFree(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  session: VoiceInputSession,
  enabled: boolean,
) {
  const m = useMessages();
  const ref = scopeThreadRef(environmentId, threadId);
  const ownerKey = `${scopedThreadKey(ref)}:${useId()}`;
  const focused = useIsFocused();
  const permissionAtom = permissions(environmentId);
  const permitted = useAtomValue(permissionAtom);
  const supportedAtom = support(environmentId);
  const supported = useAtomValue(supportedAtom);
  const mcpSignInAtom = mcpSignIn(ref);
  const disabledReason = handsFreeStartReason(supported, useAtomValue(mcpSignInAtom));
  const visible = enabled && focused && permitted && !!native;
  const available = visible && supported;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const phase = state?.ownerKey === ownerKey ? state.phase : null;
  const active = phase !== null;
  const key = `hands-free:${ownerKey}`;
  const windowFocus = useRef<ReturnType<typeof observeHandsFreeFocus> | null>(null);
  const requesting = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android can lose window focus while AppState stays active, including during the first permission request.
  useLayoutEffect(() => {
    if (!available) return;
    const observer = observeHandsFreeFocus(() => {
      if (controller.getSnapshot()?.ownerKey === ownerKey) controller.stop();
    });
    windowFocus.current = observer;
    return () => {
      observer.dispose();
      windowFocus.current = null;
    };
  }, [available, ownerKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The microphone and speaker belong to the focused thread and the selected audio route.
  useLayoutEffect(() => {
    if (!active) return;
    if (!available) {
      controller.stop();
      return;
    }
    session.setOwnerFocused(key, true);
    const route = native?.addListener("onAudioRouteLost", controller.stop);
    const unwatch = appAtomRegistry.subscribe(voiceRouteAtom, controller.stop);
    const unsubscribe = session.subscribe(() => {
      if (session.ownerKey !== key && voiceInputBlocksSubmission(session.controller.currentState))
        controller.stop();
    });
    return () => {
      route?.remove();
      unwatch();
      unsubscribe();
      if (controller.getSnapshot()?.ownerKey === ownerKey) controller.stop();
      session.setOwnerFocused(key, false);
    };
  }, [active, available, key, ownerKey, session]);
  const start = async () => {
    if (disabledReason) return Dialog.alert(m(handsFreeCopy[disabledReason]));
    const observer = windowFocus.current;
    if (
      !observer?.foreground() ||
      requesting.current ||
      voiceInputBlocksSubmission(session.controller.currentState)
    )
      return;
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(preferences)) return;
    const readAloud = preferences.value.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS;
    if (readAloud.provider === "off") return Dialog.alert(m(handsFreeCopy.setup));
    const route = appAtomRegistry.get(voiceRouteAtom);
    requesting.current = true;
    const granted = await observer.requestPermission().catch(() => false);
    requesting.current = false;
    const foreground = () => observer.foreground() && appAtomRegistry.get(voiceRouteAtom) === route;
    if (!foreground() || voiceInputBlocksSubmission(session.controller.currentState)) return;
    if (!granted) return Dialog.alert(m(MICROPHONE_PERMISSION_ERROR));
    controller.start({
      ownerKey,
      resolve: m,
      settings: () => {
        const current = appAtomRegistry.get(mobilePreferencesAtom);
        return (
          (AsyncResult.isSuccess(current) && current.value.handsFree) || DEFAULT_HANDS_FREE_SETTINGS
        );
      },
      readAloud,
      player: readAloudController,
      uuid: uuidv4,
      error: (message) => Dialog.alert(message),
      foreground,
      thread: handsFreeThread({
        registry: appAtomRegistry,
        commands: threadEnvironment,
        ref,
        stateAtom: environmentThreadDetails.stateAtom(ref),
        shells: environmentThreadShells,
        shellStatus: environmentShell.statusAtom(ref.environmentId),
        permissionAtom,
        supportedAtom,
        mcpSignInAtom,
        creationSource: "mobile",
      }),
      capture: (target) =>
        session.start({
          ownerKey: target.ownerKey,
          readDraft: target.readDraft,
          commitDraft: (text, selection, _rebase, locale) =>
            target.commitDraft(text, selection, locale),
          handsFree: target,
        }),
      finish: () => (session.ownerKey === key ? session.controller.stop() : Promise.resolve()),
      cancel: () => session.cancel(key),
    });
  };
  return {
    phase,
    reason: state?.reasonLabel,
    start: visible && !active ? start : undefined,
    disabledReason,
  };
}

export function HandsFreeBar({
  phase,
  reason,
}: {
  reason: string | undefined;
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
        {resolve(reason ?? handsFreeCopy[phase])}
      </AppText>
      {phase !== "attention" && (
        <Pressable
          accessibilityRole="button"
          className="min-h-11 justify-center px-2"
          onPress={paused ? controller.resume : controller.pause}
        >
          <AppText className="text-sm text-primary">
            {resolve(paused ? handsFreeCopy.resume : handsFreeCopy.pause)}
          </AppText>
        </Pressable>
      )}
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
