import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { AppState, Platform } from "react-native";

export function createVoiceRecordingPermission(onBackground: () => void) {
  let requesting = false;
  let disposed = false;
  let resume: (() => void) | null = null;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") resume?.();
    if (state === "background" && !requesting) onBackground();
  });
  return {
    requestPermission: async () => {
      if (Platform.OS !== "android") return requestRecordingPermissionsAsync();
      // Android's permission activity backgrounds the app; resume before preparing Google's model.
      requesting = true;
      try {
        const permission = await requestRecordingPermissionsAsync();
        if (!disposed && AppState.currentState !== "active") {
          await new Promise<void>((resolve) => {
            resume = resolve;
          });
        }
        return permission;
      } finally {
        requesting = false;
        resume = null;
      }
    },
    dispose: () => {
      disposed = true;
      subscription.remove();
      resume?.();
    },
  };
}

export function observeHandsFreeFocus(stop: () => void) {
  let focused = true;
  let disposed = false;
  let resume: (() => void) | undefined;
  const foreground = () => !disposed && focused && AppState.currentState === "active";
  const changed = () => {
    if (foreground()) resume?.();
    else stop();
  };
  const state = AppState.addEventListener("change", changed);
  const blur =
    Platform.OS === "android" &&
    AppState.addEventListener("blur", () => {
      focused = false;
      changed();
    });
  const focus =
    Platform.OS === "android" &&
    AppState.addEventListener("focus", () => {
      focused = true;
      changed();
    });
  return {
    foreground,
    requestPermission: async () => {
      const current = await getRecordingPermissionsAsync();
      if (!foreground() || current.granted || !current.canAskAgain) return current.granted;
      const permission = await requestRecordingPermissionsAsync();
      // The permission dialog can return before Android restores both app and window focus.
      if (permission.granted && !disposed && !foreground()) {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        resume = undefined;
      }
      return permission.granted;
    },
    dispose: () => {
      disposed = true;
      state.remove();
      if (blur) blur.remove();
      if (focus) focus.remove();
      resume?.();
    },
  };
}
