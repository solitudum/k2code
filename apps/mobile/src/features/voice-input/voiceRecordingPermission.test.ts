import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  state: "active",
  listeners: new Set<(state: string) => void>(),
  blur: new Set<() => void>(),
  focus: new Set<() => void>(),
  request: vi.fn<() => Promise<{ granted: boolean; canAskAgain: boolean }>>(),
}));

vi.mock("expo-audio", () => ({
  getRecordingPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
  requestRecordingPermissionsAsync: mocks.request,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: {
    get currentState() {
      return mocks.state;
    },
    addEventListener: (event: "change" | "focus" | "blur", listener: () => void) => {
      const listeners = event === "change" ? mocks.listeners : mocks[event];
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  },
}));

import { createVoiceRecordingPermission, observeHandsFreeFocus } from "./voiceRecordingPermission";

function changeAppState(state: string) {
  mocks.state = state;
  mocks.listeners.forEach((listener) => listener(state));
}

it("keeps dictation alive while Android's permission activity backgrounds the app", async () => {
  const permission = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
  mocks.request.mockReturnValue(permission.promise);
  const interrupted = vi.fn();
  const recording = createVoiceRecordingPermission(interrupted);
  let settled = false;
  const result = recording.requestPermission().then((value) => {
    settled = true;
    return value;
  });

  changeAppState("background");
  permission.resolve({ granted: true, canAskAgain: true });
  await Promise.resolve();
  expect(settled).toBe(false);
  changeAppState("active");
  expect(await result).toMatchObject({ granted: true });
  expect(interrupted).not.toHaveBeenCalled();

  changeAppState("background");
  expect(interrupted).toHaveBeenCalledOnce();
  recording.dispose();
});

it("waits for the permission activity to restore window focus and stops on Android blur while active", async () => {
  changeAppState("active");
  const permission = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
  const requested = Promise.withResolvers<void>();
  mocks.request.mockImplementationOnce(() => {
    requested.resolve();
    return permission.promise;
  });
  const stop = vi.fn();
  const observer = observeHandsFreeFocus(stop);
  const armed = vi.fn();
  const start = observer.requestPermission().then(armed);
  await requested.promise;
  mocks.blur.forEach((listener) => listener());
  changeAppState("background");
  permission.resolve({ granted: true, canAskAgain: true });
  changeAppState("active");
  await Promise.resolve();
  expect(observer.foreground()).toBe(false);
  expect(armed).not.toHaveBeenCalled();
  mocks.focus.forEach((listener) => listener());
  await start;
  expect(armed).toHaveBeenCalledWith(true);
  expect(observer.foreground()).toBe(true);
  stop.mockClear();
  mocks.blur.forEach((listener) => listener());
  expect(observer.foreground()).toBe(false);
  expect(stop).toHaveBeenCalledOnce();
  observer.dispose();
  expect(mocks.focus.size).toBe(0);
  expect(mocks.blur.size).toBe(0);
});
