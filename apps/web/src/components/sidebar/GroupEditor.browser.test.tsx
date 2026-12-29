import "../../index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { readThreadShells, useQuietThreadShells } from "../../state/entities";
import { saveGroupInstructions } from "../../state/groupInstructions";
import { makeThreadFixture } from "../../test-fixtures";
import { GroupEditor } from "./GroupEditor";

vi.mock("../../state/groupInstructions", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    groupMachinesAtom: Atom.make(
      ["local", "remote"].map((environmentId) => ({
        environmentId,
        label: environmentId,
        canGroup: true,
        canWrite: true,
        online: true,
        supported: true,
        instructions: new Map(),
      })),
    ),
    saveGroupInstructions: vi.fn(),
  };
});
vi.mock("../../hooks/useScratchProject", () => ({ useScratchProject: () => ({}) }));
vi.mock("../../hooks/useHandleNewThread", () => ({ useHandleNewThread: () => ({}) }));
vi.mock("../../state/entities", () => ({
  useDelegatedUnderParent: () => new Set(),
  useProjects: () => [{ environmentId: "local", id: "project", title: "Workspace" }],
  useQuietThreadShells: vi.fn(),
  readThreadShells: vi.fn(),
}));

function defaultShells(group?: ThreadGroup) {
  return ["local", "remote"].map((name, index) =>
    makeThreadFixture({
      title: name,
      id: ThreadId.make("same-id"),
      projectId: ProjectId.make("project"),
      environmentId: EnvironmentId.make(name),
      ...(group && index === 0 ? { group } : {}),
    }),
  );
}

it("keeps selections across searches and saves instructions to both machines under the new group id", async () => {
  vi.mocked(saveGroupInstructions).mockReset().mockResolvedValue(true);
  vi.mocked(useQuietThreadShells).mockReset().mockReturnValue(defaultShells());
  const apply = vi.fn().mockResolvedValue(undefined);
  await using screen = await render(
    <GroupEditor group={undefined} initialThreads={[]} onApply={apply} close={() => {}} />,
  );
  await userEvent.fill(screen.getByRole("textbox", { name: "Group name" }), "Launch");
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Instructions" }),
    "Keep release notes short.",
  );

  for (const name of ["local", "remote"]) {
    await userEvent.fill(screen.getByRole("searchbox"), name);
    await userEvent.click(screen.getByRole("checkbox"));
  }
  await userEvent.click(screen.getByRole("button", { name: "Create group" }));
  await vi.waitFor(() => expect(apply).toHaveBeenCalledOnce());
  const [group, threads] = apply.mock.calls[0]!;
  expect(group.name).toBe("Launch");
  expect(threads).toMatchObject([{ environmentId: "local" }, { environmentId: "remote" }]);
  expect(saveGroupInstructions).toHaveBeenCalledExactlyOnceWith(
    group.id,
    "Keep release notes short.",
    new Set(["local", "remote"]),
  );
});

it("edits a group's icon and color and lets the user remove an icon inherited from a member", async () => {
  vi.mocked(saveGroupInstructions).mockReset().mockResolvedValue(true);
  const memberGroup: ThreadGroup = {
    id: "group-1",
    name: "Launch",
    icon: { kind: "lucide", name: "rocket", color: "blue" },
  };
  const [visible, hidden] = defaultShells(memberGroup);
  vi.mocked(useQuietThreadShells).mockReset().mockReturnValue([visible!]);
  vi.mocked(readThreadShells)
    .mockReset()
    .mockReturnValue([visible!, { ...hidden!, group: memberGroup }]);

  const applyUpdate = vi.fn().mockResolvedValue(undefined);
  {
    await using screen = await render(
      <GroupEditor
        group={{ id: "group-1", name: "Launch" }}
        initialThreads={[]}
        onApply={applyUpdate}
        close={() => {}}
      />,
    );
    await expect
      .element(screen.getByText("Change the group's name, icon, and color."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Remove icon" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Green" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(applyUpdate).toHaveBeenCalledOnce());
    const [updatedGroup, updatedThreads] = applyUpdate.mock.calls[0]!;
    expect(updatedGroup).toEqual({
      id: "group-1",
      name: "Launch",
      icon: { kind: "lucide", name: "rocket", color: "green" },
    });
    expect(updatedThreads).toMatchObject([{ environmentId: "local" }, { environmentId: "remote" }]);
  }

  const applyRemove = vi.fn().mockResolvedValue(undefined);
  {
    await using screen = await render(
      <GroupEditor
        group={{ id: "group-1", name: "Launch" }}
        initialThreads={[]}
        onApply={applyRemove}
        close={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Remove icon" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(applyRemove).toHaveBeenCalledOnce());
    const [clearedGroup, clearedThreads] = applyRemove.mock.calls[0]!;
    expect(clearedGroup).toEqual({ id: "group-1", name: "Launch" });
    expect("icon" in clearedGroup).toBe(false);
    expect(clearedThreads).toMatchObject([{ environmentId: "local" }, { environmentId: "remote" }]);
  }
});
