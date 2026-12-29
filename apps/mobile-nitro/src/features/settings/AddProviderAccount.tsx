import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AccountDriver,
  accountDisplayName,
  newAccountInstance,
} from "@t3tools/client-runtime/provider-accounts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { plainTypedText } from "@t3tools/client-runtime/typed-text";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ActionRow, ChoiceRow } from "./controls.tsx";
import type { ProvidersEnvironment } from "@t3tools/client-runtime/providers-matrix";

function focusOnMount(input: TextInputRef | null) {
  input?.focus();
}

export function AddProviderAccount({
  environment,
  accounts,
  showEnvironment,
}: {
  readonly environment: ProvidersEnvironment;
  readonly accounts: ReadonlyArray<AccountDriver>;
  readonly showEnvironment: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [adding, setAdding] = useState(false);
  const [driver, setDriver] = useState<string>(accounts[0]?.driver ?? "");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = accounts.find((candidate) => candidate.driver === driver) ?? accounts[0];
  if (account === undefined) return null;

  const close = () => {
    setAdding(false);
    setName("");
    setError(null);
  };
  const add = async () => {
    if (pending) return;
    if (name.trim().length === 0) {
      setError(m(msg("Enter a name for this account.")));
      return;
    }
    setPending(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.mutateProviderInstance,
      {
        environmentId: environment.environmentId,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "create",
            ...newAccountInstance({ driver: account.driver, name, uniqueId: randomUUID() }),
          },
        },
      },
      { reportFailure: false, reportDefect: false },
    );
    setPending(false);
    if (result._tag === "Success") return close();
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (errorDisplayMessage(failure, m) ?? failure.message)
        : m(msg("Could not add the account.")),
    );
  };

  if (!adding) {
    return (
      <ActionRow
        icon="person.badge.plus"
        title={
          showEnvironment
            ? m(msg`Add account on ${{ environment: environment.label }}`)
            : m(msg("Add account"))
        }
        onPress={() => setAdding(true)}
      />
    );
  }
  return (
    <View>
      {accounts.length > 1
        ? accounts.map((entry) => (
            <ChoiceRow
              key={entry.driver}
              title={entry.name}
              selected={entry.driver === account.driver}
              disabled={pending}
              onPress={() => setDriver(entry.driver)}
            />
          ))
        : null}
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
      >
        <TextInput
          ref={focusOnMount}
          verbatim
          placeholder={m(msg("Name, e.g. Work"))}
          defaultValue=""
          onTextChanged={(change) => setName(change.text)}
          onBeforeTextChange={(edit) =>
            pending ? edit.text : plainTypedText(edit.text, edit.proposedText)
          }
          layout={{ height: 44, paddingLeft: 12, paddingRight: 12, borderWidth: 1 }}
          style={{ cornerRadius: 10, borderColor: theme.borderSubtle, opacity: pending ? 0.5 : 1 }}
        />
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(
            msg`Adds ${{ account: accountDisplayName(account.name, name.trim() || "…") }}. Sign in to it from its row once it appears.`,
          )}
        </Text>
        {error !== null ? (
          <Text fontSize={15} color={theme.danger} numberOfLines={0}>
            {error}
          </Text>
        ) : null}
        <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button label={m(msg("Cancel"))} compact disabled={pending} onPress={close} />
          <Button
            label={m(msg("Add"))}
            tone="primary"
            compact
            disabled={pending}
            onPress={() => void add()}
          />
        </View>
      </View>
    </View>
  );
}
