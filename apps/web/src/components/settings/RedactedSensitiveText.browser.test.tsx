import "~/index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { __setClientSettingsForTests, persistClientSettingsPatch } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { redactedPlaceholder, RedactedSensitiveText } from "./RedactedSensitiveText";

const EMAIL = "alice@example.com";

function element() {
  return (
    <RedactedSensitiveText
      value={EMAIL}
      ariaLabel="Toggle account email visibility"
      revealTooltip="Click to reveal email"
      hideTooltip="Click to hide email"
    />
  );
}

describe("RedactedSensitiveText", () => {
  it("blurs by default and reveals on click, renders plainly when blur is off, and updates live", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _restoreSettings = {
      [Symbol.dispose]() {
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };

    await using screen = await render(element());
    const button = screen.getByRole("button", { name: "Toggle account email visibility" });
    await expect.element(button).toHaveTextContent(redactedPlaceholder(EMAIL));
    await expect.element(button).toHaveClass("blur-xs");

    await userEvent.click(button);
    await expect.element(button).toHaveTextContent(EMAIL);
    await expect.element(button).not.toHaveClass("blur-xs");

    await act(async () => {
      await persistClientSettingsPatch({ blurAccountEmails: false }, async () => undefined);
    });
    expect(screen.container.querySelector("button")).toBeNull();
    const plain = screen.getByText(EMAIL, { exact: true });
    await expect.element(plain).toBeVisible();
    await expect.element(plain).not.toHaveClass("blur-xs");

    await act(async () => {
      await persistClientSettingsPatch({ blurAccountEmails: true }, async () => undefined);
    });
    const reblurred = screen.getByRole("button", { name: "Toggle account email visibility" });
    await expect.element(reblurred).toHaveTextContent(redactedPlaceholder(EMAIL));
    await expect.element(reblurred).toHaveClass("blur-xs");
  });

  it("keeps unblurred truncated text aligned on the surrounding text baseline", async () => {
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, blurAccountEmails: false });
    using _restoreSettings = {
      [Symbol.dispose]() {
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };

    const textRect = (node: ChildNode) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };

    await using screen = await render(
      <div className="space-y-4 text-xs leading-normal">
        <div data-testid="inline-row">
          Authenticated as{" "}
          <RedactedSensitiveText
            value={EMAIL}
            ariaLabel="Toggle account email visibility"
            revealTooltip="Click to reveal email"
            hideTooltip="Click to hide email"
            className="max-w-full truncate"
          />{" "}
          (ChatGPT Business Subscription)
        </div>
        <div className="w-20" data-testid="narrow-row">
          <RedactedSensitiveText
            value="very.long.email.address@example.com"
            ariaLabel="Toggle narrow email visibility"
            revealTooltip="Click to reveal email"
            hideTooltip="Click to hide email"
            className="max-w-full truncate"
          />
        </div>
      </div>,
    );

    const inlineRow = screen.getByTestId("inline-row").element();
    const plain = screen.getByText(EMAIL, { exact: true }).element();
    const prefixRect = textRect(inlineRow.firstChild!);
    const emailRect = textRect(plain.firstChild!);
    expect(Math.abs(emailRect.bottom - prefixRect.bottom)).toBeLessThanOrEqual(1);

    const narrowEmail = screen.getByText("very.long.email.address@example.com").element();
    expect(getComputedStyle(narrowEmail).textOverflow).toBe("ellipsis");
    expect(narrowEmail.clientWidth).toBeLessThan(narrowEmail.scrollWidth);
  });
});
