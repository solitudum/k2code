import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "legacy", name: "Legacy model", isLegacy: true },
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps Enter on the saved model when earlier legacy rows are collapsed", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Original model/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("original");
});

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("shows each Codex account's own quota before choosing a model", async () => {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
  };
  const checkedAt = "2026-11-26T19:00:00.000Z";
  const entries = deriveProviderInstanceEntries(
    [21, 100].map((usedPercent, index) => ({
      instanceId: ProviderInstanceId.make(`codex-account-${index}`),
      driver: ProviderDriverKind.make("codex"),
      displayName: `Account ${index}`,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt,
      models: [{ slug: "shared", name: "Shared model", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "primary",
            kind: "session" as const,
            label: "Session",
            windowDurationMins: 300,
            usedPercent,
          },
          { id: "secondary", kind: "weekly" as const, label: "Weekly", usedPercent: 84 },
        ],
      },
    })),
  );
  const onChange = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={entries[0]!.instanceId}
      model="shared"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose account"
      onInstanceModelChange={onChange}
    />,
  );
  await screen.getByRole("button", { name: "Choose account" }).click();
  const firstAccount = page.getByRole("button", {
    name: "Account 0, 5h: 79% left, Weekly: 16% left",
  });
  const secondAccount = page.getByRole("button", {
    name: "Account 1, 5h: 0% left, Weekly: 16% left",
  });
  await expect.element(firstAccount).toHaveAttribute("aria-pressed", "true");
  await expect.element(firstAccount.getByText("79%", { exact: true })).toBeVisible();
  await expect.element(firstAccount.getByText("16%", { exact: true })).toBeVisible();
  // Both accounts' limits are visible in the sidebar without clicking through them.
  await expect.element(secondAccount.getByText("0%", { exact: true })).toBeVisible();
  await expect.element(secondAccount.getByText("16%", { exact: true })).toBeVisible();
  await secondAccount.click();
  await expect.element(secondAccount).toHaveAttribute("aria-pressed", "true");
  const favorites = page.getByRole("button", { name: "Favorites", exact: true });
  await favorites.click();
  await favorites.click();
  await expect.element(secondAccount).toHaveAttribute("aria-pressed", "true");
  expect(onChange).not.toHaveBeenCalled();
  await page.getByRole("option", { name: /Shared model/ }).click();
  expect(onChange).toHaveBeenCalledExactlyOnceWith(entries[1]!.instanceId, "shared");
});
