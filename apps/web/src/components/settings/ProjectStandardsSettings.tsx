import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import {
  currentProposalRule,
  type StandardsProfile,
  type StandardsSaveInput,
  type StandardsRule,
  type StandardsProposalReview,
  type StandardsSnapshot,
} from "@t3tools/contracts/standards";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsSection } from "./settingsLayout";
import type { ScopedSettingsTarget } from "./scopedSettings";

import { VerificationSettings, CheckList } from "./VerificationSettings";
function selection(profile: StandardsProfile | undefined) {
  return profile ? { id: profile.id, revision: profile.revision } : null;
}

type Change = StandardsSaveInput["change"];
interface Editor {
  readonly target: ScopedSettingsTarget;
  readonly gate: boolean;
  readonly terminal: boolean;
  readonly save: (change: Change) => Promise<boolean>;
  readonly busy: boolean;
  readonly editable: boolean;
}

export function ProjectStandardsSettings({ hidden }: { hidden?: boolean }) {
  const gt = useGT();
  const { targets, connectedEnvironments, scope } = useSettingsScope();
  const supported = targets.filter((target) =>
    connectedEnvironments.some(
      (env) =>
        env.environmentId === target.environmentId &&
        env.serverConfig?.environment.capabilities.projectStandards === true,
    ),
  );
  if (!supported.length || scope.kind === "unavailable") return null;
  return (
    <SettingsSection
      id="project-standards"
      hidden={hidden}
      title={gt`Project standards`}
      description={gt`K2 Code sends enabled rules to agents as instructions. Models can miss them. Native commands and provider subagents may not receive updates.`}
    >
      {supported.map((target) => {
        const member = scope.members.find(
          (item) => item.id === target.projectId && item.environmentId === target.environmentId,
        );
        return (
          <div
            key={JSON.stringify([target.environmentId, target.projectId])}
            className="space-y-3 p-4 text-sm"
          >
            {supported.length > 1 && (
              <h3 className="font-medium wrap-anywhere">
                {target.label} {member?.workspaceRoot}
              </h3>
            )}
            <StandardsEditor target={target} />
          </div>
        );
      })}
    </SettingsSection>
  );
}

function StandardsEditor({ target }: { readonly target: ScopedSettingsTarget }) {
  const gt = useGT();
  const { environmentId, projectId } = target;
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const terminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const gate =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .verificationGate === true;
  const editable = useAtomValue(serverEnvironment.saveStandards.permissionAtom(environmentId));
  const { data, error, refresh } = useEnvironmentQuery(
    read ? serverEnvironment.standards({ environmentId, input: { projectId } }) : null,
  );
  const catalog = useEnvironmentQuery(
    read && projectId !== null
      ? serverEnvironment.standards({
          environmentId,
          input: { projectId: null, summariesOnly: !gate },
        })
      : null,
  );
  const command = useAtomCommand(serverEnvironment.saveStandards);
  const [busy, setBusy] = useState(false);
  if (!read) return null;
  if (error || catalog.error)
    return (
      <div role="alert">
        {error ?? catalog.error}{" "}
        <Button size="xs" onClick={error ? refresh : catalog.refresh}>{gt`Retry`}</Button>
      </div>
    );
  if (!data || (projectId !== null && !catalog.data)) return <Spinner />;
  const save = async (change: Change) => {
    setBusy(true);
    const result = await command({
      environmentId,
      input: { projectId, revision: data.revision, change },
    });
    setBusy(false);
    return result._tag === "Success";
  };
  const editor = { save, busy, editable, target, gate, terminal };
  return catalog.data ? (
    <ProjectRules
      data={{
        ...data,
        profiles: catalog.data.profiles,
        defaultProfileId: catalog.data.defaultProfileId,
      }}
      editor={editor}
    />
  ) : (
    <Profiles data={data} editor={editor} />
  );
}

function Profiles({ data, editor }: { readonly data: StandardsSnapshot; readonly editor: Editor }) {
  const gt = useGT();
  const [name, setName] = useState("");
  return (
    <>
      <p className="text-xs text-muted-foreground">{gt`Save profiles here. Choose a project above to add local rules or review proposals.`}</p>
      {data.profiles.map((profile) => {
        const active = data.defaultProfileId === profile.id;
        return (
          <div key={profile.id} className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="mr-auto font-medium wrap-anywhere">{profile.name}</h3>
              <label className="flex items-center gap-2 text-xs">
                {gt`Enabled`}
                <Switch
                  size="sm"
                  checked={profile.enabled}
                  disabled={!editor.editable || editor.busy}
                  onCheckedChange={(enabled) =>
                    void editor.save({ type: "enableProfile", profileId: profile.id, enabled })
                  }
                />
              </label>
              <label className="flex items-center gap-2 text-xs">
                {gt`Environment default`}
                <Switch
                  size="sm"
                  checked={active}
                  disabled={!editor.editable || editor.busy}
                  onCheckedChange={(checked) =>
                    void editor.save({
                      type: "select",
                      profile: checked ? selection(profile) : null,
                    })
                  }
                />
              </label>
              {!active && editor.editable && (
                <ConfirmAction
                  key={profile.revision}
                  label={gt`Delete profile`}
                  editor={editor}
                  change={{ type: "deleteProfile", profileId: profile.id }}
                />
              )}
            </div>
            {editor.gate && editor.editable && (
              <VerificationSettings
                key={profile.revision}
                profile={profile}
                data={data}
                {...editor.target}
                {...editor}
              />
            )}
            <Rules rules={profile.rules} profileId={profile.id} editor={editor} />
          </div>
        );
      })}
      {editor.editable && (
        <form
          className="flex items-center gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await editor.save({ type: "createProfile", name: name.trim() }))
              setName((current) => (current === name ? "" : current));
          }}
        >
          <Input
            size="sm"
            aria-label={gt`Profile name`}
            placeholder={gt`Profile name`}
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={editor.busy || !name.trim()}>
            <PlusIcon />
            {gt`Create profile`}
          </Button>
        </form>
      )}
    </>
  );
}

function ProjectRules({
  data,
  editor,
}: {
  readonly data: StandardsSnapshot;
  readonly editor: Editor;
}) {
  const gt = useGT();
  const { binding, profiles } = data;
  const selected = binding.profileId === undefined ? data.defaultProfileId : binding.profileId;
  const profile = profiles.find((item) => item.id === selected);
  const defaultProfile = selection(profiles.find((item) => item.id === data.defaultProfileId));
  const inactive = binding.rules.filter((rule) => !data.rules.some((item) => item.id === rule.id));
  const none = gt`No profile`;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={selected ?? ""}
          disabled={!editor.editable || editor.busy}
          onValueChange={(id) => {
            const destination = profiles.find((item) => item.id === id);
            if (id && !destination) return;
            void editor.save({ type: "select", profile: selection(destination) });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Saved profile`}>
            <SelectValue>
              {profile?.name ?? none}
              {profile && !profile.enabled && ` (${gt`Disabled`})`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="">{none}</SelectItem>
            {profiles.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
                {!item.enabled && ` (${gt`Disabled`})`}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {binding.profileId === undefined && (
          <span className="text-xs text-muted-foreground">{gt`Environment default`}</span>
        )}
        {editor.editable &&
          (binding.profileId !== undefined ||
            binding.rules.length > 0 ||
            binding.verification ||
            binding.trustedDigest) && (
            <ConfirmAction
              label={gt`Reset to inherited`}
              editor={editor}
              key={JSON.stringify([data.revision, defaultProfile])}
              change={{ type: "reset", defaultProfile }}
            />
          )}
      </div>
      {editor.gate && editor.editable && (
        <VerificationSettings key={data.revision} data={data} {...editor.target} {...editor} />
      )}
      <Rules rules={data.rules} editor={editor} local={binding.rules} />
      {inactive.map((rule) => (
        <div key={rule.id} className="flex items-center gap-2 text-muted-foreground">
          <p className="flex-1 wrap-anywhere whitespace-pre-wrap">{rule.value}</p>
          <span className="text-xs">{gt`Disabled`}</span>
          {editor.editable && (
            <ConfirmAction
              key={rule.approvedAt}
              label={gt`Delete`}
              editor={editor}
              change={{ type: "removeRule", ruleId: rule.id }}
            />
          )}
        </div>
      ))}
      {data.proposals.map((proposal) => (
        <Proposal key={proposal.id} proposal={proposal} data={data} editor={editor} />
      ))}
    </>
  );
}

function ConfirmAction({
  label,
  editor,
  change,
}: {
  readonly label: string;
  readonly editor: Editor;
  readonly change: Change;
}) {
  const gt = useGT();
  const [confirm, setConfirm] = useState(false);
  if (!confirm)
    return (
      <Button size="xs" variant="ghost" disabled={editor.busy} onClick={() => setConfirm(true)}>
        {label}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {change.type === "reset" && (
        <span className="text-xs">{gt`Remove all local rules and overrides?`}</span>
      )}
      <Button size="xs" variant="ghost" onClick={() => setConfirm(false)}>{gt`Cancel`}</Button>
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={editor.busy}
        onClick={async () => {
          if (await editor.save(change)) setConfirm(false);
        }}
      >{gt`Confirm`}</Button>
    </div>
  );
}

function Rules({
  rules,
  local,
  profileId,
  editor,
}: {
  readonly rules: readonly StandardsRule[];
  readonly local?: readonly StandardsRule[];
  readonly profileId?: string;
  readonly editor: Editor;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<{ rule?: StandardsRule; value: string } | null>(null);
  const profile = profileId === undefined ? {} : { profileId };
  const edit = (rule?: StandardsRule) => (
    <div className="space-y-2">
      {draft?.rule && draft.rule.value !== rule?.value && (
        <div className="text-xs text-muted-foreground">
          {rule ? gt`Current rule` : gt`Removed`}
          <p className="wrap-anywhere whitespace-pre-wrap">{rule?.value ?? draft.rule.value}</p>
        </div>
      )}
      <Textarea
        size="sm"
        aria-label={gt`Instruction`}
        placeholder={gt`Instruction`}
        disabled={editor.busy && !draft?.rule}
        maxLength={3600}
        value={draft?.value ?? ""}
        onChange={(event) => setDraft({ ...draft, value: event.target.value })}
      />
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>{gt`Cancel`}</Button>
        <Button
          size="xs"
          disabled={!draft?.value.trim() || editor.busy || (!!draft.rule && !rule)}
          onClick={async () => {
            if (
              draft &&
              (await editor.save({
                type: "saveRule",
                ...profile,
                ...(rule ? { ruleId: rule.id } : {}),
                value: draft.value.trim(),
                enabled: rule?.enabled ?? true,
              }))
            )
              setDraft((current) => (current === draft ? null : current));
          }}
        >{gt`Save`}</Button>
      </div>
    </div>
  );
  return (
    <div className="space-y-2">
      {rules.length === 0 && !local?.length && !draft && (
        <p className="text-xs text-muted-foreground">{gt`No project rules yet.`}</p>
      )}
      {rules.map((rule) => {
        const inherited = local !== undefined && !local.some((item) => item.id === rule.id);
        return (
          <div key={rule.id} className="space-y-2 border-t border-border/60 pt-2">
            {editor.editable && draft?.rule?.id === rule.id ? (
              edit(rule)
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-36 flex-1">
                  <p className="wrap-anywhere whitespace-pre-wrap">{rule.value}</p>
                  <div className="flex gap-2 text-xs text-muted-foreground">
                    {inherited && <span>{gt`Inherited`}</span>}
                    {rule.source === "agent" && <span>{gt`Approved proposal`}</span>}
                    {!rule.enabled && <span>{gt`Disabled`}</span>}
                  </div>
                </div>
                {editor.editable && (
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setDraft({ rule, value: rule.value })}
                    >{gt`Edit`}</Button>
                    {!inherited && (
                      <ConfirmAction
                        key={rule.approvedAt}
                        label={rule.override ? gt`Reset to inherited` : gt`Delete`}
                        editor={editor}
                        change={{ type: "removeRule", ...profile, ruleId: rule.id }}
                      />
                    )}
                    <Switch
                      size="sm"
                      disabled={editor.busy}
                      checked={rule.enabled}
                      aria-label={rule.value}
                      onCheckedChange={(enabled) =>
                        void editor.save({
                          type: "saveRule",
                          ...profile,
                          ruleId: rule.id,
                          value: rule.value,
                          enabled,
                        })
                      }
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {editor.editable &&
        (draft && (!draft.rule || !rules.some((rule) => rule.id === draft.rule?.id)) ? (
          edit()
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={editor.busy || draft !== null}
            onClick={() => setDraft({ value: "" })}
          >
            <PlusIcon />
            {gt`Add rule`}
          </Button>
        ))}
    </div>
  );
}

function Proposal({
  proposal,
  data,
  editor,
}: {
  readonly proposal: StandardsProposalReview;
  readonly data: StandardsSnapshot;
  readonly editor: Editor;
}) {
  const gt = useGT();
  const [value, setValue] = useState(proposal.value);
  const [enabled, setEnabled] = useState(proposal.enabled);
  const [reviewedRevision, setReviewedRevision] = useState<string | null>(null);
  const reconcile = reviewedRevision === data.revision;
  const current = currentProposalRule(data, proposal);
  const stale = data.revision !== proposal.revision;
  const removed = !!proposal.before && !current;
  return (
    <div className="space-y-2 border-t pt-3">
      <h3 className="font-medium">{gt`Proposed rule`}</h3>
      {proposal.checks && <CheckList checks={proposal.checks} />}
      <p className="wrap-anywhere whitespace-pre-wrap text-xs text-muted-foreground">
        {proposal.rationale}
      </p>
      {current && (
        <div className="rounded-md bg-destructive/5 p-2">
          <span className="text-xs font-medium">
            {gt`Current rule`}: {current.enabled ? gt`Enabled` : gt`Disabled`}
          </span>
          <p className="wrap-anywhere whitespace-pre-wrap">{current.value}</p>
        </div>
      )}
      {removed && proposal.before && (
        <div className="rounded-md bg-destructive/5 p-2">
          <span className="text-xs font-medium">{gt`Removed`}</span>
          <p className="wrap-anywhere whitespace-pre-wrap line-through">{proposal.before.value}</p>
        </div>
      )}
      <Textarea
        size="sm"
        value={value}
        maxLength={3600}
        aria-label={gt`Proposed rule`}
        disabled={!editor.editable}
        onChange={(event) => setValue(event.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <Switch
          size="sm"
          checked={enabled}
          disabled={!editor.editable}
          onCheckedChange={setEnabled}
        />
        {gt`Enabled`}
      </label>
      {stale && (
        <p className="text-xs text-warning-foreground">{gt`Rules have changed. Review the current rules before approving.`}</p>
      )}
      {editor.editable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={editor.busy}
            onClick={() => void editor.save({ type: "reject", proposalId: proposal.id })}
          >{gt`Reject`}</Button>
          {stale && !reconcile && !removed ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setReviewedRevision(data.revision)}
            >{gt`I reviewed the changes`}</Button>
          ) : (
            <Button
              size="sm"
              disabled={
                removed || editor.busy || !value.trim() || (!!proposal.checks && !editor.terminal)
              }
              onClick={() =>
                void editor.save({
                  type: "approve",
                  proposalId: proposal.id,
                  value: value.trim(),
                  enabled,
                  reconcile,
                  ...(proposal.checks ? { checks: proposal.checks } : {}),
                })
              }
            >{gt`Approve`}</Button>
          )}
        </div>
      )}
    </div>
  );
}
