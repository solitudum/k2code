import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { currentProposalRule, type StandardsProposalReview } from "@t3tools/contracts/standards";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ActionRow, TextBlock } from "./controls.tsx";

interface Props {
  readonly member: EnvironmentProject;
  readonly environmentLabel: string;
}

export function ProjectStandardsSection(props: Props) {
  const read = useEnvironmentScope(props.member.environmentId, AuthOrchestrationReadScope);
  return read ? <ProjectStandards {...props} /> : null;
}
function ProjectStandards({ member, environmentLabel }: Props) {
  const m = useMessages();
  const { environmentId, id: projectId } = member;
  const editable = useAtomValue(serverEnvironment.saveStandards.permissionAtom(environmentId));
  const result = useAtomValue(serverEnvironment.standards({ environmentId, input: { projectId } }));
  const data = AsyncResult.getOrElse(result, () => null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function decide(proposal: StandardsProposalReview, approve: boolean) {
    if (!data || busy) return;
    setBusy(true);
    setError(null);
    const saved = await runAtomCommand(appAtomRegistry, serverEnvironment.saveStandards, {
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
            }
          : { type: "reject", proposalId: proposal.id },
      },
    });
    setBusy(false);
    if (saved._tag === "Failure") {
      const cause = squashAtomCommandFailure(saved);
      setError(cause instanceof Error ? cause.message : m(msg("An error occurred.")));
    }
  }
  const status = (enabled: boolean) => (enabled ? m(msg("Enabled")) : m(msg("Disabled")));
  return (
    <GroupedSection title={m(msg("Project standards"))}>
      <TextBlock title={environmentLabel} lines={[member.workspaceRoot]} />
      {error !== null && <TextBlock tone="danger" lines={[error]} />}
      {result._tag === "Failure" ? (
        <TextBlock tone="danger" lines={[m(msg("An error occurred."))]} />
      ) : !data ? (
        <TextBlock lines={[m(msg("Loading…"))]} />
      ) : (
        <>
          {data.rules.length === 0 && <TextBlock lines={[m(msg("No project rules yet."))]} />}
          {data.rules.map((rule) => (
            <TextBlock key={rule.id} title={rule.value} lines={[status(rule.enabled)]} />
          ))}
          {data.proposals.flatMap((proposal) => {
            const stale = proposal.revision !== data.revision;
            const current = currentProposalRule(data, proposal);
            return [
              current && (
                <TextBlock
                  key={proposal.id + "current"}
                  title={m(msg("Current rule"))}
                  lines={[current.value, status(current.enabled)]}
                />
              ),
              <TextBlock
                key={proposal.id}
                title={m(msg("Proposed rule"))}
                lines={[
                  proposal.value,
                  status(proposal.enabled),
                  proposal.rationale,
                  ...(proposal.checks?.map((check) => check.cwd + " → " + check.command) ?? []),
                  stale
                    ? m(msg("Rules changed. Review this proposal on the web or desktop."))
                    : null,
                ]}
              />,
              editable && (
                <ActionRow
                  key={proposal.id + "reject"}
                  icon="xmark"
                  title={m(msg("Reject"))}
                  disabled={busy}
                  onPress={() => void decide(proposal, false)}
                />
              ),
              editable && !stale && !proposal.checks && (
                <ActionRow
                  key={proposal.id + "approve"}
                  icon="checkmark"
                  title={m(msg("Approve"))}
                  disabled={busy}
                  onPress={() => void decide(proposal, true)}
                />
              ),
            ];
          })}
        </>
      )}
    </GroupedSection>
  );
}
