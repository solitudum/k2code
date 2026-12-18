import "../../index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { saveGroupInstructions } from "../../state/groupInstructions";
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
vi.mock("../../state/entities", async () => {
  const { makeThreadFixture } = await import("../../test-fixtures");
  return {
    useDelegatedUnderParent: () => new Set(),
    useProjects: () => [{ environmentId: "local", id: "project", title: "Workspace" }],
    useQuietThreadShells: () =>
      ["local", "remote"].map((name) =>
        makeThreadFixture({
          title: name,
          id: ThreadId.make("same-id"),
          projectId: ProjectId.make("project"),
          environmentId: EnvironmentId.make(name),
        }),
      ),
  };
});

it("keeps selections across searches and saves instructions to both machines under the new group id", async () => {
  vi.mocked(saveGroupInstructions).mockReset().mockResolvedValue(true);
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
