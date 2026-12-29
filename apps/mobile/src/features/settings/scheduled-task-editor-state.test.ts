import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import { createDraft } from "./scheduledTaskDraft";
import {
  clearStandaloneScheduledTaskModelPicker,
  openStandaloneScheduledTaskModelPicker,
  readScheduledTaskEditor,
  scheduledTaskEditorSessionAtom,
  standaloneScheduledTaskModelPickerAtom,
  startScheduledTaskEditor,
  takeScheduledTaskNewLink,
  updateStandaloneScheduledTaskModelPicker,
  updateScheduledTaskEditor,
} from "./scheduled-task-editor-state";

afterEach(() => {
  appAtomRegistry.set(scheduledTaskEditorSessionAtom, null);
  clearStandaloneScheduledTaskModelPicker();
});

describe("scheduled task voice draft", () => {
  const editor = {
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: createDraft(null, null),
  };

  it("keeps the prompt outside the screen and retains its original change baseline", () => {
    startScheduledTaskEditor(editor);
    const original = appAtomRegistry.get(scheduledTaskEditorSessionAtom)!;
    const ownerKey = `scheduled-task:${original.id}`;
    updateScheduledTaskEditor(
      (current) =>
        current && {
          ...current,
          draft: { ...current.draft, prompt: "spoken prompt" },
        },
      null,
    );

    expect(readScheduledTaskEditor(ownerKey, null)?.draft.prompt).toBe("spoken prompt");
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.initial).toBe(editor);
  });
});

describe("new scheduled task link", () => {
  const editing = {
    environmentId: EnvironmentId.make("environment"),
    environmentLabel: "Environment",
    draft: createDraft(null, null),
  };
  const newTaskLink = {
    routes: [
      { name: "Home" },
      {
        name: "SettingsSheet",
        state: {
          routes: [{ name: "SettingsScheduledTasks" }, { name: "SettingsScheduledTaskNew" }],
        },
      },
    ],
  };

  it("drops the last edited task so the new-task screen starts from the default", () => {
    startScheduledTaskEditor(editing);
    expect(takeScheduledTaskNewLink(newTaskLink)).toBe(newTaskLink);
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)).toBeNull();
  });
});

describe("standalone scheduled task model picker", () => {
  it("opens, updates live selection and runtime mode, and clears cleanly", () => {
    const onSelectModel = vi.fn();
    const onUpdateRuntimeMode = vi.fn();
    const initialSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    };

    expect(updateStandaloneScheduledTaskModelPicker((current) => current)).toBeNull();

    openStandaloneScheduledTaskModelPicker({
      environmentId: EnvironmentId.make("environment"),
      projectId: ProjectId.make("project"),
      selection: initialSelection,
      runtimeMode: "approval-required",
      onSelectModel,
      onUpdateRuntimeMode,
    });

    const updated = updateStandaloneScheduledTaskModelPicker((current) => ({
      ...current,
      selection: {
        ...initialSelection,
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      runtimeMode: "full-access",
    }));

    expect(updated?.selection).toEqual({
      instanceId: "codex",
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(updated?.runtimeMode).toBe("full-access");
    expect(appAtomRegistry.get(standaloneScheduledTaskModelPickerAtom)).toBe(updated);

    clearStandaloneScheduledTaskModelPicker();
    expect(appAtomRegistry.get(standaloneScheduledTaskModelPickerAtom)).toBeNull();
  });
});
