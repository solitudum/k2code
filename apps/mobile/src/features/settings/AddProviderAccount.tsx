import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AccountDriver,
  accountDisplayName,
  newAccountInstance,
} from "@t3tools/client-runtime/provider-accounts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { uuidv4 } from "../../lib/uuid";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ProvidersEnvironment } from "@t3tools/client-runtime/providers-matrix";

export function AddProviderAccount({
  environment,
  accounts,
  showEnvironment,
}: {
  readonly environment: ProvidersEnvironment;
  readonly accounts: ReadonlyArray<AccountDriver>;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [adding, setAdding] = useState(false);
  const [driver, setDriver] = useState<string>(accounts[0]?.driver ?? "");
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = accounts.find((candidate) => candidate.driver === driver) ?? accounts[0];
  if (account === undefined) return null;

  function close() {
    setAdding(false);
    setName("");
    setError(null);
  }
  async function add() {
    if (pending || account === undefined) return;
    if (name.trim().length === 0) {
      setError(gt`Enter a name for this account.`);
      return;
    }
    setPending(true);
    setError(null);
    const result = await mutate({
      environmentId: environment.environmentId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "create",
          ...newAccountInstance({ driver: account.driver, name, uniqueId: uuidv4() }),
        },
      },
    });
    setPending(false);
    if (result._tag === "Success") return close();
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error
        ? (errorDisplayMessage(failure, m) ?? failure.message)
        : gt`Could not add the account.`,
    );
  }

  if (!adding) {
    return (
      <ListActionRow
        icon="person.badge.plus"
        label={
          showEnvironment
            ? gt`Add account on ${{ environment: environment.label }}`
            : gt`Add account`
        }
        description={accounts.map((entry) => entry.name).join(", ")}
        onPress={() => setAdding(true)}
      />
    );
  }
  return (
    <View className="gap-3 px-4 py-3">
      {accounts.length > 1 ? (
        <SegmentedControl
          options={accounts.map((entry) => ({ value: entry.driver, label: entry.name }))}
          selected={account.driver}
          onSelect={setDriver}
          size="compact"
        />
      ) : null}
      <TextInput
        accessibilityLabel={gt`Account name`}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder={gt`Name, e.g. Work`}
        autoFocus
        autoCorrect={false}
        editable={!pending}
        returnKeyType="done"
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void add()}
      />
      <Text textRole="footnote" className="text-foreground-muted">
        {gt`Adds ${{ account: accountDisplayName(account.name, name.trim() || "…") }}. Sign in to it from its row once it appears.`}
      </Text>
      {error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <View className="flex-row justify-end gap-2">
        <ControlPill variant="pill" label={gt`Cancel`} disabled={pending} onPress={close} />
        <ControlPill
          variant="primary"
          label={gt`Add`}
          disabled={pending}
          onPress={() => void add()}
        />
      </View>
    </View>
  );
}
