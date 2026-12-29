import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { Recipe } from "@t3tools/contracts/recipe";
import { ScheduledTaskError, type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ModelOption } from "../../lib/modelOptions";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    upsert: vi.fn(),
    alert: vi.fn(),
    confirm: vi.fn(),
    navigate: vi.fn(),
    preventRemove: null as ((event: { data: { action: unknown } }) => void) | null,
    tasks: [] as ScheduledTask[],
    recipe: null as Recipe | null,
    config: null as ServerConfig | null,
    modelOptions: [] as ModelOption[],
    timePicker: null as {
      value: Date;
      onValueChange: (event: unknown, selected: Date) => void;
    } | null,
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  View: Children,
  TextInput: () => null,
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => false, navigate: mocks.navigate }),
  usePreventRemove: (_prevent: boolean, callback: NonNullable<typeof mocks.preventRemove>) => {
    mocks.preventRemove = callback;
  },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@expo/ui/community/datetime-picker", () => ({
  DateTimePicker: (props: NonNullable<typeof mocks.timePicker>) => {
    mocks.timePicker = props;
    return null;
  },
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert, confirm: mocks.confirm }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
  ENVIRONMENT_MACHINE_SYMBOLS: {},
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
  }: {
    actions: readonly { id: string; title: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    actions.map(({ id, title }) => (
      <button key={id} onClick={() => onPressAction({ nativeEvent: { event: id } })}>
        Select {title}
      </button>
    )),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("./components/ScheduledTaskPromptField", () => ({ ScheduledTaskPromptField: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("../../state/threads", () => ({ threadFamilies: {} }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ tryCopyTextWithHaptic: vi.fn() }));
vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: () => ({ blocksSubmission: false }),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({
    value,
    disabled,
    accessibilityLabel,
    onValueChange,
  }: {
    value: boolean;
    disabled?: boolean;
    accessibilityLabel?: string;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      Toggle enabled
    </button>
  ),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [
    { environmentId: "environment", id: "project", title: "Project" },
    { environmentId: "environment", id: "changed", title: "New destination" },
    { environmentId: "target", id: "target-project", title: "Target project" },
  ],
  useServerConfigs: () => new Map(),
  useEnvironmentServerConfig: () =>
    mocks.config ??
    (mocks.recipe
      ? {
          environment: {
            platform: { machine: "desktop" },
            capabilities: { recipes: true, scheduledTaskThreadModes: true },
          },
          providers: [],
        }
      : null),
  useQuietThreadShell: () => null,
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [
      { environmentId: "environment", label: "Environment", serverConfig: mocks.config },
    ],
    availableTargets: [
      { environmentId: "environment", label: "Environment", serverConfig: mocks.config },
      { environmentId: "target", label: "Target", serverConfig: null },
    ],
    selectedProjectKey: null,
    projectGroups: [],
  }),
}));
vi.mock("../../lib/modelOptions", () => ({
  buildModelOptions: () => mocks.modelOptions,
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  usePreparedConnection: () => ({ _tag: "None" }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    scheduledTasksLive: () => "tasks",
    recipesLive: () => "recipes",
    getRecipe: () => "recipe",
    upsertScheduledTask: { permissionAtom: () => Atom.make(true) },
    setScheduledTaskEnabled: { permissionAtom: () => Atom.make(true) },
    runScheduledTaskNow: { permissionAtom: () => Atom.make(true) },
    deleteScheduledTask: { permissionAtom: () => Atom.make(true) },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (request: unknown) => ({
    data:
      request === "tasks"
        ? { tasks: mocks.tasks, threads: [] }
        : request === "recipes"
          ? [mocks.recipe]
          : request === "recipe"
            ? mocks.recipe
            : null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.upsert }));
vi.mock("../../state/queries", () => ({
  usePaginatedBranches: () => ({ refs: [], data: null, error: null }),
}));

import { appAtomRegistry } from "../../state/atom-registry";
import { editDraft } from "./scheduledTaskDraft";
import {
  clearStandaloneScheduledTaskModelPicker,
  openStandaloneScheduledTaskModelPicker,
  scheduledTaskEditorSessionAtom,
  standaloneScheduledTaskModelPickerAtom,
  startScheduledTaskEditor,
} from "./scheduled-task-editor-state";
import {
  MaintenanceTasks,
  SettingsScheduledTaskEditRouteScreen,
  SettingsScheduledTasksRouteScreen,
} from "./SettingsScheduledTasksRouteScreen";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.alert.mockReset();
  mocks.confirm.mockReset();
  mocks.navigate.mockReset();
  mocks.upsert.mockReset();
  mocks.timePicker = null;
  mocks.recipe = null;
  mocks.config = null;
  mocks.modelOptions = [];
  const task: ScheduledTask = {
    id: ScheduledTaskId.make("task"),
    title: "Task",
    prompt: "Prompt",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "05:00" },
    projectId: ProjectId.make("project"),
    threadId: null,
    sendMode: "queue",
    workspaceStrategy: { type: "root" },
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "model",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "mobile",
    createdAt: "2026-10-22T00:00:00.000Z",
    updatedAt: "2026-10-22T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
  mocks.tasks = [task];
  mocks.upsert.mockResolvedValue({ _tag: "Success", value: { task } });
  const draft = editDraft(task);
  startScheduledTaskEditor({
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: { ...draft, schedule: { ...draft.schedule, intervalMinutes: "60" } },
  });
  act(() =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SettingsScheduledTaskEditRouteScreen />
      </RegistryContext.Provider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  appAtomRegistry.set(scheduledTaskEditorSessionAtom, null);
  clearStandaloneScheduledTaskModelPicker();
});
function button(label: string) {
  const element = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
it("lets Android Back close the discard question", () => {
  act(() => mocks.preventRemove?.({ data: { action: { type: "GO_BACK" } } }));

  // Android Back closes a confirm, and an alert with a Cancel button unless it opts out.
  const alertOptions = mocks.alert.mock.lastCall?.[3];
  expect(mocks.confirm.mock.calls.length + mocks.alert.mock.calls.length).toBe(1);
  expect(mocks.confirm.mock.calls.length === 1 || alertOptions?.cancelable !== false).toBe(true);
});
describe("scheduled task batched edits", () => {
  it("submits the selected interval when saved before React commits", async () => {
    await act(async () => {
      button("Interval").click();
      button("Save changes").click();
    });
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        id: "task",
        requireExisting: true,
        schedule: { type: "interval", everyMs: 3_600_000 },
      }),
    });
  });
  it("keeps Plan mode when editing a maintenance task", async () => {
    const task = {
      ...mocks.tasks[0]!,
      interactionMode: "plan" as const,
      threadMode: "new_thread" as const,
      maintenance: {
        templateId: "docs" as const,
        templateVersion: 1,
        action: "report" as const,
        skipUnchanged: false,
        maxMinutes: 30,
        defaultBranch: false,
        notify: "findings" as const,
      },
    };
    mocks.tasks = [task];
    act(() =>
      startScheduledTaskEditor({
        environmentId: EnvironmentId.make("environment"),
        environmentLabel: "Environment",
        draft: editDraft(task),
      }),
    );
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledWith({
      environmentId: "environment",
      input: expect.objectContaining({ interactionMode: "plan" }),
    });
  });
  it("saves only current inputs at the recipe's new fixed project", async () => {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    mocks.recipe = {
      id: "review",
      revision: 2,
      name: "Review",
      description: "",
      template: "{{area}}",
      variables: [{ name: "area" }],
      projectId: ProjectId.make("changed"),
      modelSelection: mocks.tasks[0]!.modelSelection,
      workspaceStrategy: { type: "root" },
      runtimeMode: "approval-required",
      interactionMode: "default",
    };
    act(() =>
      startScheduledTaskEditor({
        ...editor,
        draft: {
          ...editor.draft,
          recipe: { id: "review", values: { area: "billing", obsolete: "old" } },
          threadMode: "new_thread",
        },
      }),
    );
    await act(async () => button("Save changes").click());
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        projectId: "changed",
        recipe: { id: "review", values: { area: "billing" } },
      }),
    });
  });

  it("keeps changes another client saved while the form was open", async () => {
    const live = { ...mocks.tasks[0]!, prompt: "Prompt from another client", enabled: false };
    mocks.tasks = [live];
    await act(async () => button("Interval").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert).toHaveBeenCalledOnce();
    // Fields left out of the request keep their stored value.
    expect({ ...live, ...mocks.upsert.mock.lastCall?.[0].input }).toMatchObject({
      schedule: { type: "interval", everyMs: 3_600_000 },
      prompt: live.prompt,
      enabled: false,
    });
  });
  it("updates the task it created when saved again after another screen covered it", async () => {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    act(() => startScheduledTaskEditor({ ...editor, draft: { ...editor.draft, task: null } }));
    await act(async () => button("Create task").click());
    await act(async () => button("Save changes").click());
    expect(mocks.upsert.mock.calls.map(([{ input }]) => input.id)).toEqual([undefined, "task"]);
  });
  it("keeps a fixed time on a DST spring-forward day in the phone's zone", () => {
    const editor = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current;
    if (!editor) throw new Error("Missing editor");
    const previousZone = process.env.TZ;
    process.env.TZ = "America/New_York";
    vi.useFakeTimers({ toFake: ["Date"] });
    // 02:00 to 02:59 does not exist in New York on this day.
    vi.setSystemTime(new Date("2026-03-08T12:00:00-04:00"));
    try {
      act(() =>
        startScheduledTaskEditor({
          ...editor,
          draft: { ...editor.draft, schedule: { ...editor.draft.schedule, timeOfDay: "02:30" } },
        }),
      );
      const timeRow = Array.from(container.querySelectorAll("button")).find((element) =>
        element.textContent?.startsWith("Time"),
      );
      if (!timeRow) throw new Error("Missing time row");
      const label = timeRow.textContent;
      act(() => timeRow.click());
      const picker = mocks.timePicker;
      if (!picker) throw new Error("Missing time picker");
      // Native pickers keep the value's date and set the chosen local hour and minute.
      const picked = new Date(picker.value);
      picked.setHours(2, 30);
      act(() => picker.onValueChange({}, picked));
      expect({
        label,
        pickerTime: [picker.value.getHours(), picker.value.getMinutes()],
        saved: appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft.schedule
          .timeOfDay,
      }).toEqual({
        label: `Time${new Date(Date.UTC(2000, 0, 1, 2, 30)).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
          timeZone: "UTC",
        })}`,
        pickerTime: [2, 30],
        saved: "02:30",
      });
    } finally {
      vi.useRealTimers();
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  });
  it("clears a stale standalone model picker target before opening the TaskForm picker", () => {
    openStandaloneScheduledTaskModelPicker({
      environmentId: EnvironmentId.make("environment"),
      projectId: ProjectId.make("project"),
      selection: mocks.tasks[0]!.modelSelection,
      runtimeMode: "approval-required",
      onSelectModel: vi.fn(),
      onUpdateRuntimeMode: vi.fn(),
    });
    const modelButton = Array.from(container.querySelectorAll("button")).find((element) =>
      element.getAttribute("aria-label")?.startsWith("Model,"),
    );
    if (!modelButton) throw new Error("Missing Model button");
    act(() => modelButton.click());
    expect(appAtomRegistry.get(standaloneScheduledTaskModelPickerAtom)).toBeNull();
    expect(mocks.navigate).toHaveBeenCalledWith("SettingsScheduledTaskModel");
  });
});

describe("maintenance per-task model selection", () => {
  const codexSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  };
  const cursorSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("cursor"),
    model: "claude-sonnet-4-6",
  };
  const codexOption: ModelOption = {
    key: "codex:gpt-5.4",
    slug: "gpt-5.4",
    label: "GPT-5.4",
    subtitle: "",
    providerKey: "codex",
    providerLabel: "Codex",
    providerDriver: "codex",
    isDefault: true,
    isLegacy: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning effort",
          type: "select",
          options: [
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
    selection: codexSelection,
  };
  const cursorOption: ModelOption = {
    key: "cursor:claude-sonnet-4-6",
    slug: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    subtitle: "",
    providerKey: "cursor",
    providerLabel: "Cursor",
    providerDriver: "cursor",
    isDefault: false,
    isLegacy: false,
    capabilities: {
      optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean", currentValue: true }],
    },
    selection: cursorSelection,
  };

  function buttonByLabel(ariaLabel: string) {
    const element = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.getAttribute("aria-label") === ariaLabel,
    );
    if (!element) throw new Error(`Missing button with aria-label: ${ariaLabel}`);
    return element;
  }

  it("preserves draft model and runtime mode across worktree fallback and clears draft on success", async () => {
    mocks.tasks = [];
    mocks.modelOptions = [codexOption, cursorOption];
    mocks.config = {
      settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: codexSelection },
      providers: [
        {
          instanceId: codexSelection.instanceId,
          driver: "codex",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: codexSelection.model, capabilities: codexOption.capabilities }],
        },
        {
          instanceId: ProviderInstanceId.make("cursor"),
          models: [{ slug: "claude-sonnet-4-6", capabilities: cursorOption.capabilities }],
        },
      ],
      managedPolicy: {
        organization: "Acme",
        lockedSettings: [],
        limits: { maxRuntimeMode: "auto-accept-edits" },
      },
    } as unknown as ServerConfig;

    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <MaintenanceTasks
            environmentId={EnvironmentId.make("environment")}
            projectId={ProjectId.make("project")}
            label="Maintenance tasks"
          />
        </RegistryContext.Provider>,
      ),
    );

    act(() => buttonByLabel("Model for Dependency updates: Codex: GPT-5.4").click());
    expect(mocks.navigate).toHaveBeenCalledWith("SettingsScheduledTaskModel");

    const standalone = appAtomRegistry.get(standaloneScheduledTaskModelPickerAtom);
    if (!standalone) throw new Error("Expected standalone picker target");
    act(() => {
      standalone.onSelectModel(cursorSelection);
      standalone.onUpdateRuntimeMode("full-access");
    });

    expect(buttonByLabel("Model for Dependency updates: Cursor: Claude Sonnet 4.6")).toBeDefined();

    mocks.upsert
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail(
          new ScheduledTaskError({
            message: "Worktree unavailable",
            worktreeUnavailable: true,
          }),
        ),
      })
      .mockResolvedValueOnce({ _tag: "Success" });

    await act(async () => {
      buttonByLabel("Dependency updates").click();
    });

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    const confirmArgs = mocks.confirm.mock.calls[0]?.[0] as { onConfirm: () => void };
    await act(async () => {
      confirmArgs.onConfirm();
    });

    expect(mocks.upsert).toHaveBeenNthCalledWith(2, {
      environmentId: "environment",
      input: expect.objectContaining({
        projectId: "project",
        workspaceStrategy: { type: "root" },
        runtimeMode: "auto-accept-edits",
        modelSelection: {
          instanceId: "cursor",
          model: "claude-sonnet-4-6",
          options: [{ id: "fastMode", value: false }],
        },
      }),
    });

    expect(buttonByLabel("Model for Dependency updates: Codex: GPT-5.4")).toBeDefined();
  });

  it("serializes back-to-back model and runtime mode edits on a created task without overwriting", async () => {
    const existing: ScheduledTask = {
      ...mocks.tasks[0]!,
      id: ScheduledTaskId.make("maint-1"),
      title: "Dependency updates",
      enabled: false,
      modelSelection: codexSelection,
      runtimeMode: "approval-required",
      maintenance: {
        templateId: "dependencies",
        templateVersion: 1,
        action: "report",
        skipUnchanged: true,
        maxMinutes: 30,
        defaultBranch: true,
        notify: "findings",
      },
    };
    const brokenRecipeTask: ScheduledTask = {
      ...existing,
      id: ScheduledTaskId.make("maint-recipe"),
      title: "Broken recipe task",
      recipe: { id: "deleted", values: {} },
      recipeMissing: true,
      maintenance: {
        action: "report",
        skipUnchanged: true,
        maxMinutes: 30,
        defaultBranch: true,
        notify: "findings",
      },
    };
    mocks.tasks = [existing, brokenRecipeTask];
    mocks.modelOptions = [codexOption];
    mocks.config = { settings: DEFAULT_SERVER_SETTINGS, providers: [] } as unknown as ServerConfig;

    let resolveFirst!: (value: { _tag: "Success" }) => void;
    const firstPromise = new Promise<{ _tag: "Success" }>((resolve) => {
      resolveFirst = resolve;
    });
    mocks.upsert.mockReturnValueOnce(firstPromise).mockResolvedValueOnce({ _tag: "Success" });

    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <MaintenanceTasks
            environmentId={EnvironmentId.make("environment")}
            projectId={ProjectId.make("project")}
            label="Maintenance tasks"
          />
        </RegistryContext.Provider>,
      ),
    );

    expect(buttonByLabel("Model for Broken recipe task: Codex: GPT-5.4").disabled).toBe(true);

    act(() => buttonByLabel("Model for Dependency updates: Codex: GPT-5.4").click());
    const standalone = appAtomRegistry.get(standaloneScheduledTaskModelPickerAtom);
    if (!standalone) throw new Error("Expected standalone picker target");

    const highSelection: ModelSelection = {
      ...codexSelection,
      options: [{ id: "reasoningEffort", value: "high" }],
    };

    await act(async () => {
      standalone.onSelectModel(highSelection);
      await Promise.resolve();
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);

    act(() => {
      standalone.onUpdateRuntimeMode("full-access");
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({ _tag: "Success" });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.upsert).toHaveBeenNthCalledWith(2, {
      environmentId: "environment",
      input: expect.objectContaining({
        id: "maint-1",
        enabled: false,
        modelSelection: highSelection,
        runtimeMode: "full-access",
      }),
    });
  });

  it("shows the formatted model label and unavailable fallback in Settings -> Scheduled tasks", () => {
    mocks.tasks = [
      {
        ...mocks.tasks[0]!,
        id: ScheduledTaskId.make("task-available"),
        modelSelection: {
          ...codexSelection,
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
      {
        ...mocks.tasks[0]!,
        id: ScheduledTaskId.make("task-missing"),
        title: "Missing model task",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "retired-model",
        },
      },
    ];
    mocks.modelOptions = [codexOption];

    act(() =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SettingsScheduledTasksRouteScreen />
        </RegistryContext.Provider>,
      ),
    );

    expect(container.textContent).toContain("Codex: GPT-5.4 (High)");
    expect(container.textContent).toContain("retired-model (Unavailable)");
  });
});
