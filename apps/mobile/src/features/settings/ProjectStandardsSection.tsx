import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { currentProposalRule, type StandardsProposalReview } from "@t3tools/contracts/standards";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

export function ProjectStandardsSection({
  member,
  environmentLabel,
}: {
  readonly member: EnvironmentProject;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const { environmentId, id: projectId } = member;
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const editable = useAtomValue(serverEnvironment.saveStandards.permissionAtom(environmentId));
  const { data, error } = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId } }) : null,
  );
  const save = useAtomCommand(serverEnvironment.saveStandards);
  const [busy, setBusy] = useState(false);
  if (!read) return null;
  async function decide(proposal: StandardsProposalReview, approve: boolean) {
    if (!data || busy) return;
    setBusy(true);
    await save({
      environmentId,
      input: {
        projectId,
        revision: data.revision,
        change: approve
          ? {
              type: "approve",
              proposalId: proposal.id,
              value: proposal.value,
              enabled: proposal.enabled,
              reconcile: false,
              ...(proposal.checks ? { checks: proposal.checks } : {}),
            }
          : { type: "reject", proposalId: proposal.id },
      },
    });
    setBusy(false);
  }
  return (
    <SettingsSection title={gt`Project standards`}>
      <View className="gap-2 p-4">
        <Text className="text-xs text-foreground-muted" selectable>
          {environmentLabel}: {member.workspaceRoot}
        </Text>
        {error ? (
          <Text className="text-danger">{error}</Text>
        ) : !data ? (
          <Text className="text-foreground-muted">{gt`Loading…`}</Text>
        ) : (
          <>
            {data.rules.length === 0 && (
              <Text className="text-foreground-muted">{gt`No project rules yet.`}</Text>
            )}
            {data.rules.map((rule) => (
              <View key={rule.id} className="gap-1 border-t border-border-subtle pt-2">
                <Text className="text-base text-foreground" selectable>
                  {rule.value}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {rule.enabled ? gt`Enabled` : gt`Disabled`}
                </Text>
              </View>
            ))}
            {data.proposals.map((proposal) => {
              const stale = proposal.revision !== data.revision;
              const current = currentProposalRule(data, proposal);
              return (
                <View key={proposal.id} className="gap-2 border-t border-border-subtle pt-3">
                  {current && (
                    <>
                      <Text className="text-xs text-foreground-muted">{gt`Current rule`}</Text>
                      <Text className="text-foreground" selectable>
                        {current.value}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {current.enabled ? gt`Enabled` : gt`Disabled`}
                      </Text>
                    </>
                  )}
                  <Text className="text-sm font-medium text-foreground">{gt`Proposed rule`}</Text>
                  <Text className="text-foreground" selectable>
                    {proposal.value}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {proposal.enabled ? gt`Enabled` : gt`Disabled`}
                  </Text>
                  <Text className="text-sm text-foreground-muted" selectable>
                    {proposal.rationale}
                  </Text>
                  {proposal.checks?.map((check) => (
                    <Text key={JSON.stringify([check.name, check.command, check.cwd])} selectable>
                      {check.name}:{" "}
                      {check.required
                        ? gt({ context: "required verification check" })`Required`
                        : gt`Optional`}{" "}
                      ({check.phase === "fast" ? gt`Fast` : gt`Expensive`}, {check.timeoutSeconds}s)
                      {"\n"}
                      {check.cwd} → {check.command}
                    </Text>
                  ))}
                  {stale && (
                    <Text className="text-sm text-foreground-muted">{gt`Rules changed. Review this proposal on the web or desktop.`}</Text>
                  )}
                  {editable && (
                    <View className="flex-row flex-wrap gap-2">
                      <Button
                        size="compact"
                        label={gt`Reject`}
                        disabled={busy}
                        onPress={() => void decide(proposal, false)}
                      />
                      {!stale && (!proposal.checks || terminal) && (
                        <Button
                          size="compact"
                          tone="primary"
                          label={gt`Approve`}
                          disabled={busy}
                          onPress={() => void decide(proposal, true)}
                        />
                      )}
                    </View>
                  )}
                </View>
              );
            })}
          </>
        )}
      </View>
    </SettingsSection>
  );
}
