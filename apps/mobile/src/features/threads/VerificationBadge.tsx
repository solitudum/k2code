import { useAtomValue } from "@effect/atom-react";
import {
  checkStatus,
  verificationLabel,
  verificationReason,
  standardsPrompt,
  presetLabel,
  emptyPolicy,
} from "@t3tools/client-runtime/state/threads";
import { AuthTerminalOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ProjectId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { StandardsProfile } from "@t3tools/contracts/standards";
import {
  type VerificationDetails,
  verificationActive,
  verificationPresets,
  type VerificationPolicy,
} from "@t3tools/contracts/verification";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Modal, ScrollView, View, Switch } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function VerificationBadge({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = thread;
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const { data: job } = useEnvironmentQuery(
    read
      ? serverEnvironment.verificationSubscribeThread({ environmentId, input: { threadId } })
      : null,
  );
  const [details, setDetails] = useState<VerificationDetails | null>(null);
  const get = useAtomCommand(serverEnvironment.verificationGet);
  const cancel = useAtomCommand(serverEnvironment.verificationCancel);
  const run = useAtomCommand(serverEnvironment.verificationRun);
  const canRun = useAtomValue(serverEnvironment.verificationRun.permissionAtom(environmentId));
  const canCancel = useAtomValue(
    serverEnvironment.verificationCancel.permissionAtom(environmentId),
  );
  if (!job) return null;
  const input = { threadId, id: job.id };
  const refresh = async () => {
    const result = await get({ environmentId, input });
    if (result._tag === "Success") setDetails(result.value);
  };
  const expanded = details?.id === job.id;
  return (
    <View className="gap-1 px-3 py-1">
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
          label={verificationLabel(job, m)}
          onPress={() => (expanded ? setDetails(null) : void refresh())}
        />
        {verificationActive(job.status)
          ? canCancel && (
              <Button
                size="compact"
                label={gt`Cancel`}
                onPress={() => void cancel({ environmentId, input })}
              />
            )
          : canRun &&
            job.trusted && (
              <Button
                size="compact"
                label={gt`Rerun`}
                onPress={() => void run({ environmentId, input: { threadId, rerunId: job.id } })}
              />
            )}
      </View>
      {expanded && (
        <ScrollView className="max-h-44">
          {details.reason && (
            <Text className="text-sm text-foreground" selectable>
              {verificationReason(details.reason, m)}
            </Text>
          )}
          {details.results.map((result) => (
            <Text
              className="text-sm text-foreground"
              selectable
              key={JSON.stringify([result.name, result.command, result.cwd])}
            >
              {result.name}: {checkStatus(result.status, m)}
              {"\n"}
              {result.cwd} → {result.command || gt`Unconfigured`}
            </Text>
          ))}
          {(details.status !== job.status || details.completed !== job.completed) && (
            <Button size="compact" label={gt`Refresh`} onPress={() => void refresh()} />
          )}
        </ScrollView>
      )}
    </View>
  );
}

export function StandardsSheet({
  environmentId,
  projectId,
  close,
  compose,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  close: () => void;
  compose: (text: string) => void;
}) {
  const gt = useGT();
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const m = useMessages();
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const editable = useAtomValue(serverEnvironment.saveStandards.permissionAtom(environmentId));
  const detect = useAtomCommand(serverEnvironment.standardsDetect);
  const canDetect = useAtomValue(serverEnvironment.standardsDetect.permissionAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.saveStandards);
  const { data } = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId } }) : null,
  );
  const { data: catalog } = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId: null } }) : null,
  );
  const [draft, setDraft] = useState<{
    policy: VerificationPolicy;
    revision: string;
    profile?: StandardsProfile;
    instruction?: string;
  } | null>(null);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [repair, setRepair] = useState(false);
  const incomplete = draft?.policy.checks.some((check) => check.required && !check.command.trim());
  const approve = async () => {
    if (!draft || busy || incomplete) return;
    setBusy(true);
    const result = await save({
      environmentId,
      input: {
        projectId,
        revision: draft.revision,
        change: {
          type: "configure",
          verification:
            draft.profile && repair === draft.policy.retryLimit > 0
              ? null
              : { ...draft.policy, retryLimit: repair ? draft.policy.retryLimit || 1 : 0 },
          trust,
          ...(draft.profile
            ? { profile: { id: draft.profile.id, revision: draft.profile.revision } }
            : {}),
          ...(draft.instruction ? { instruction: draft.instruction } : {}),
        },
      },
    });
    setBusy(false);
    if (result._tag === "Success") close();
  };
  return (
    <Modal visible presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
      <ScrollView className="flex-1 bg-background" contentInsetAdjustmentBehavior="automatic">
        <View className="gap-4 px-5 py-8">
          <Text className="text-xl font-semibold text-foreground">{gt`Project standards`}</Text>
          {!editable || !terminal ? (
            <Text>{gt`Read only`}</Text>
          ) : !data || !catalog ? (
            <Text>{gt`Loading…`}</Text>
          ) : draft ? (
            <>
              <Text className="text-foreground" selectable>
                {draft.profile?.rules
                  .map(
                    (rule) =>
                      data.binding.rules.find((local) => local.id === rule.id)?.value ?? rule.value,
                  )
                  .join("\n") ?? draft.instruction}
              </Text>
              {data.binding.rules
                .filter((r) => !r.override)
                .map((r) => (
                  <Text key={r.id}>{r.value}</Text>
                ))}
              {draft.policy.checks.map((check) => (
                <Text
                  key={JSON.stringify([check.name, check.command, check.cwd])}
                  className="text-foreground"
                  selectable
                >
                  {check.name}:{" "}
                  {check.required
                    ? gt({ context: "required verification check" })`Required`
                    : gt`Optional`}{" "}
                  ({check.phase === "fast" ? gt`Fast` : gt`Expensive`}, {check.timeoutSeconds}s)
                  {"\n"}
                  {check.cwd} → {check.command || gt`Unconfigured`}
                </Text>
              ))}
              {draft.policy.checks.length > 0 && (
                <>
                  <Text>
                    {gt`Require checks before opening a PR`}:{" "}
                    {draft.policy.strict ? gt`Enabled` : gt`Disabled`}
                  </Text>
                  <View className="flex-row items-center gap-2">
                    <Switch value={repair} onValueChange={setRepair} />
                    <Text>{gt`Automatic repairs`}</Text>
                  </View>
                  <View className="flex-row items-center gap-2">
                    <Switch value={trust} onValueChange={setTrust} />
                    <Text className="flex-1">{gt`Trust these commands to run automatically in this project`}</Text>
                  </View>
                </>
              )}
              {incomplete && (
                <Text className="text-foreground">{gt`A required check has no command. Set it up in Project standards on web or desktop.`}</Text>
              )}
              <Button
                tone="primary"
                label={gt`Approve`}
                disabled={busy || incomplete || draft.revision !== data.revision}
                onPress={() => void approve()}
              />
            </>
          ) : (
            <>
              {canDetect && (
                <>
                  <Text className="text-foreground">{gt`Use a preset`}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    {verificationPresets.map((preset) => (
                      <Button
                        key={preset}
                        disabled={busy}
                        label={presetLabel(preset, m)}
                        size="compact"
                        onPress={async () => {
                          setBusy(true);
                          const result = await detect({
                            environmentId,
                            input: { projectId, preset },
                          });
                          setBusy(false);
                          if (result._tag === "Success") {
                            const policy = data.verification ?? emptyPolicy;
                            setRepair(policy.retryLimit > 0);
                            setDraft({
                              policy: { ...policy, checks: result.value.checks },
                              revision: data.revision,
                              instruction: result.value.instruction,
                            });
                          }
                        }}
                      />
                    ))}
                  </View>
                </>
              )}
              <Text>{gt`Use a saved profile`}</Text>
              {catalog.profiles.length ? (
                catalog.profiles.map((profile) => (
                  <Button
                    key={profile.id}
                    disabled={busy || !profile.enabled}
                    label={profile.name}
                    onPress={() => {
                      setRepair(!!profile.verification?.retryLimit);
                      setDraft({
                        policy: profile.verification ?? emptyPolicy,
                        revision: data.revision,
                        profile,
                      });
                    }}
                  />
                ))
              ) : (
                <Text>{gt`No saved profiles`}</Text>
              )}
              <Button
                label={gt`Set up with the agent`}
                onPress={() => {
                  compose(m(standardsPrompt));
                  close();
                }}
              />
            </>
          )}
          <Button label={gt`Cancel`} onPress={close} />
        </View>
      </ScrollView>
    </Modal>
  );
}
