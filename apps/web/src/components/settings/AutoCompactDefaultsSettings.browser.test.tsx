import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  AutoCompactDefaultsContent,
  type AutoCompactAccountOverride,
  type AutoCompactDefaultFieldModel,
} from "./AutoCompactDefaultsSettings";

const laptopId = EnvironmentId.make("laptop");

function makeFields(
  overrides?: Partial<
    Record<AutoCompactDefaultFieldModel["driver"], Partial<AutoCompactDefaultFieldModel>>
  >,
): AutoCompactDefaultFieldModel[] {
  return (["antigravity", "codex", "claudeAgent"] as const).map((driver) => ({
    driver,
    persisted: "",
    mixed: false,
    lockReason: undefined,
    ...overrides?.[driver],
  }));
}

describe("AutoCompactDefaultsContent", () => {
  it("validates inputs inline before committing and resets non-empty defaults", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AutoCompactDefaultsContent
        scopeKey="laptop"
        fields={makeFields({ codex: { persisted: "200000" } })}
        unavailable={false}
        overrides={[]}
        hasMultipleEnvironments={false}
        canClearOverrides={false}
        isClearingOverrides={false}
        onCommit={onCommit}
        onClearOverrides={vi.fn()}
      />,
    );

    const antigravity = page.getByRole("textbox", { name: "Antigravity" });
    const codex = page.getByRole("textbox", { name: "Codex" });
    const claude = page.getByRole("textbox", { name: "Claude" });

    await expect.element(antigravity).toHaveAttribute("placeholder", "e.g. 300000 or 80%");
    await expect.element(codex).toHaveValue("200000");
    await expect.element(claude).toHaveAttribute("placeholder", "e.g. 300000");

    await userEvent.fill(antigravity, "5%");
    await userEvent.tab();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter at least 50,000 tokens or 10% to 100%.");
    expect(onCommit).not.toHaveBeenCalled();

    await userEvent.fill(antigravity, " 80% ");
    await userEvent.tab();
    expect(onCommit).toHaveBeenCalledWith("antigravity", "80%");

    await userEvent.click(page.getByRole("button", { name: "Clear Codex auto-compact default" }));
    expect(onCommit).toHaveBeenLastCalledWith("codex", "");
  });

  it("shows Mixed placeholder safely and locks only managed drivers", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AutoCompactDefaultsContent
        scopeKey="laptop,vps"
        fields={makeFields({
          antigravity: { mixed: true },
          codex: { persisted: "200000", lockReason: "Managed by Acme." },
        })}
        unavailable={false}
        overrides={[]}
        hasMultipleEnvironments
        canClearOverrides={false}
        isClearingOverrides={false}
        onCommit={onCommit}
        onClearOverrides={vi.fn()}
      />,
    );

    const antigravity = page.getByRole("textbox", { name: "Antigravity" });
    await expect.element(antigravity).toHaveAttribute("placeholder", "Mixed");

    // Canceling an invalid edit in a mixed field clears the error without wiping environments.
    await userEvent.fill(antigravity, "5%");
    await userEvent.tab();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await userEvent.clear(antigravity);
    await userEvent.tab();
    expect(onCommit).not.toHaveBeenCalled();

    await expect
      .element(page.getByRole("group", { name: "Codex" }))
      .toHaveAttribute("aria-description", "Managed by Acme.");
    expect(
      page.getByRole("button", { name: "Clear Codex auto-compact default" }).elements(),
    ).toHaveLength(0);

    const claude = page.getByRole("textbox", { name: "Claude" });
    await userEvent.fill(claude, "300000");
    await userEvent.tab();
    expect(onCommit).toHaveBeenCalledWith("claudeAgent", "300000");
  });

  it("links account overrides and gates Clear overrides", async () => {
    const onClearOverrides = vi.fn();
    const baturId = ProviderInstanceId.make("codex_batur");
    const overrides: AutoCompactAccountOverride[] = [
      {
        environmentId: laptopId,
        environmentLabel: "Laptop",
        instanceId: baturId,
        driver: "codex",
        displayName: "Batur",
        value: "200000",
        instance: {
          driver: ProviderDriverKind.make("codex"),
          displayName: "Batur",
          config: { setupMode: "managed", autoCompactTokenLimit: "200000" },
        },
        managed: false,
      },
    ];

    await using screen = await render(
      <AutoCompactDefaultsContent
        scopeKey="laptop"
        fields={makeFields()}
        unavailable={false}
        overrides={overrides}
        hasMultipleEnvironments={false}
        canClearOverrides={false}
        isClearingOverrides={false}
        onCommit={vi.fn()}
        onClearOverrides={onClearOverrides}
      />,
    );

    const link = page.getByRole("link", { name: /Batur.*\(200000\)/ });
    await expect.element(link).toBeVisible();
    await expect
      .element(link)
      .toHaveAttribute(
        "href",
        `/settings/providers?instanceId=${baturId}#provider-instance-${baturId}-runtime`,
      );
    expect(page.getByRole("button", { name: "Clear overrides" }).elements()).toHaveLength(0);

    await screen.rerender(
      <AutoCompactDefaultsContent
        scopeKey="laptop"
        fields={makeFields()}
        unavailable={false}
        overrides={overrides}
        hasMultipleEnvironments={false}
        canClearOverrides
        isClearingOverrides={false}
        onCommit={vi.fn()}
        onClearOverrides={onClearOverrides}
      />,
    );

    await userEvent.click(page.getByRole("button", { name: "Clear overrides" }));
    expect(onClearOverrides).toHaveBeenCalledOnce();
  });
});
