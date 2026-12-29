import { RegistryContext } from "@effect/atom-react";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { StandardsSnapshot } from "@t3tools/contracts/standards";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { ProjectStandardsSettings } from "./ProjectStandardsSettings";

vi.mock("./SettingsScopeContext", async (original) => ({
  ...(await original()),
  useSettingsScope: () => ({
    targets: [{ environmentId: "local", projectId: "app" }],
    scope: { kind: "project", members: [] },
    connectedEnvironments: [
      {
        environmentId: "local",
        serverConfig: { environment: { capabilities: { projectStandards: true } } },
      },
    ],
  }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", async (original) => ({
  ...(await original()),
  useAtomCommand: () => vi.fn(),
}));
vi.mock("../../state/server", async (original) => {
  const actual = await original<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      standards: () => snapshot,
      saveStandards: { ...actual.serverEnvironment.saveStandards, permissionAtom: () => allowed },
    },
  };
});

const allowed = Atom.make(true);
const snapshot = Atom.make<AsyncResult.AsyncResult<StandardsSnapshot>>(AsyncResult.initial());

it("keeps rule and proposal drafts across revisions but requires a new review", async () => {
  const registry = AtomRegistry.make();
  const data: StandardsSnapshot = {
    revision: "2",
    defaultProfileId: null,
    profiles: [],
    binding: { rules: [] },
    rules: [
      {
        id: "existing",
        kind: "instruction",
        source: "user",
        value: "Keep snapshots",
        approvedAt: "2026-01-01T00:00:00.000Z",
        override: false,
        enabled: true,
      },
    ],
    proposals: [
      {
        id: "proposal",
        threadId: ThreadId.make("thread"),
        revision: "1",
        value: "Use pnpm",
        enabled: true,
        before: null,
        rationale: "Lockfile",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
  registry.set(snapshot, AsyncResult.success(data));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ProjectStandardsSettings />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Edit" }).click();
  const rule = screen.getByRole("textbox", { name: "Instruction" });
  const proposal = screen.getByRole("textbox", { name: "Proposed rule" });
  await rule.fill("Keep fixtures");
  await proposal.fill("Use vp");
  const review = screen.getByRole("button", { name: "I reviewed the changes" });
  await review.click();
  await expect.element(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  await act(() =>
    registry.set(
      snapshot,
      AsyncResult.success({
        ...data,
        revision: "3",
        rules: [{ ...data.rules[0]!, value: "Update snapshots" }],
      }),
    ),
  );
  await expect.element(rule).toHaveValue("Keep fixtures");
  await expect.element(screen.getByText("Update snapshots")).toBeVisible();
  await expect.element(proposal).toHaveValue("Use vp");
  await expect.element(review).toBeVisible();
});
