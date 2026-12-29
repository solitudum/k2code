import { useAtomValue } from "@effect/atom-react";
import {
  ACCOUNT_TERMS_COMPANIES,
  MULTIPLE_ACCOUNTS_FAQ_URL,
} from "@t3tools/client-runtime/new-provider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { T, Var } from "gt-react";
import { ExternalLinkIcon, InfoIcon } from "lucide-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { InlineButton } from "../ui/button";

/** Shown while adding a Claude, Codex, or Antigravity account when the environment already has one signed in. */
export function MultipleAccountsNote({
  environmentId,
  driver,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
}) {
  const company = ACCOUNT_TERMS_COMPANIES.get(driver);
  const show = useAtomValue(providersIgnoringCheckedAtAtom(environmentId), (providers) =>
    providers.some(
      (provider) => provider.driver === driver && provider.auth.status === "authenticated",
    ),
  );
  if (!show || !company) return null;
  return (
    <Alert variant="info" role="note">
      <InfoIcon aria-hidden />
      <AlertDescription>
        <p>
          <T>
            Using more than one account is subject to <Var>{company}</Var>'s terms.{" "}
            <InlineButton
              render={<a href={MULTIPLE_ACCOUNTS_FAQ_URL} target="_blank" rel="noreferrer" />}
            >
              More info
              <ExternalLinkIcon aria-hidden className="size-3" />
            </InlineButton>
          </T>
        </p>
      </AlertDescription>
    </Alert>
  );
}
