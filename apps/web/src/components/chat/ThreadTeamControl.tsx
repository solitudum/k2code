import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { THREAD_TEAM_MAX_MEMBERS, type ThreadTeam } from "@t3tools/contracts/threadTeam";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { GaugeIcon, PlusIcon, UsersIcon, XIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { useThreadShell } from "~/state/entities";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { canUseThreadTeamAtom, draftTeamAtom } from "~/state/threadTeam";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { CrossReviewerPicker, reviewerTraits } from "./CrossReviewReviewer";
import { PickerProviderName } from "./ModelPickerSidebar";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";

const NO_TEAM: ThreadTeam = [];

/**
 * The team of the composer's thread. A draft keeps it until its first message starts the thread
 * with it; a started thread saves each change on its server. Side chats and delegated work have none.
 */
export function ComposerTeamControl({
  routeKind,
  routeThreadRef,
  ...control
}: {
  readonly routeKind: "server" | "draft";
  readonly routeThreadRef: ScopedThreadRef;
} & Omit<Parameters<typeof ThreadTeamControl>[0], "team" | "onSave">) {
  const gt = useGT();
  const m = useMessages();
  const available = useAtomValue(canUseThreadTeamAtom(routeThreadRef.environmentId));
  const shell = useThreadShell(routeKind === "server" ? routeThreadRef : null);
  const draftAtom = draftTeamAtom(scopedThreadKey(routeThreadRef));
  const draftTeam = useAtomValue(draftAtom);
  const setTeam = useOrchestrationCommand(threadEnvironment.setTeam, { reportFailure: false });
  if (!available) return null;
  if (routeKind === "draft") {
    return (
      <ThreadTeamControl
        {...control}
        team={draftTeam}
        onSave={(team) => {
          appAtomRegistry.set(draftAtom, team);
          return Promise.resolve(true);
        }}
      />
    );
  }
  if (shell === null || !isListedThreadLineage(shell.lineage)) return null;
  return (
    <ThreadTeamControl
      {...control}
      team={shell.team ?? NO_TEAM}
      onSave={async (team) => {
        const result = await setTeam({
          environmentId: routeThreadRef.environmentId,
          input: { threadId: routeThreadRef.threadId, team },
        });
        if (result._tag !== "Failure") return true;
        toastManager.add({
          type: "error",
          title: gt`Could not save the team`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`Check the connection and try again.`,
        });
        return false;
      }}
    />
  );
}

/** The composer's team button: how many models the thread's agent leads, and the editor for them. */
function ThreadTeamControl({
  environmentId,
  lead,
  team,
  instanceEntries,
  size,
  disabled,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly lead: ModelSelection;
  readonly team: ThreadTeam;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly size: ComposerControlSize;
  readonly disabled: boolean;
  /** Resolves false when the team could not be saved, which keeps the editor open. */
  readonly onSave: (team: ThreadTeam) => Promise<boolean>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label =
    team.length === 0
      ? gt`Team: add models for this thread's agent to lead`
      : gt`Team of ${{ count: team.length + 1 }}`;
  return (
    <>
      <SharedTooltipTrigger
        label={label}
        render={
          <ComposerControl
            size={size}
            aria-label={label}
            aria-pressed={team.length > 0}
            disabled={disabled}
            data-thread-team-control=""
            onClick={() => setOpen(true)}
          >
            <ComposerControlIcon icon={UsersIcon} size={size} />
            {team.length > 0 ? (
              <span data-composer-control-label className="tabular-nums">
                {team.length + 1}
              </span>
            ) : null}
          </ComposerControl>
        }
      />
      {open ? (
        <ThreadTeamDialog
          environmentId={environmentId}
          lead={lead}
          team={team}
          instanceEntries={instanceEntries}
          onSave={onSave}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ThreadTeamDialog({
  environmentId,
  lead,
  team,
  instanceEntries,
  onSave,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly lead: ModelSelection;
  readonly team: ThreadTeam;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly onSave: (team: ThreadTeam) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [members, setMembers] = useState<ThreadTeam>(team);
  const [saving, setSaving] = useState(false);
  const ready = instanceEntries.filter(isProviderInstancePickerReady);
  const leadTraits = reviewerTraits(providers, lead, m);
  const entryFor = (selection: ModelSelection) =>
    instanceEntries.find((item) => item.instanceId === selection.instanceId);
  const identity = (selection: ModelSelection) => {
    const entry = entryFor(selection);
    return (
      <div className="flex min-w-0 max-w-full items-center gap-2 font-medium">
        {entry ? (
          <>
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={entry.displayName}
              acpRegistryAgentId={entry.acpRegistryAgentId}
              acpRegistryIconUrl={entry.acpRegistryIconUrl}
              iconClassName="size-5"
              className="size-5 shrink-0"
            />
            <PickerProviderName entry={entry} />
          </>
        ) : (
          <span className="truncate text-sm">{selection.instanceId}</span>
        )}
      </div>
    );
  };
  const modelName = (selection: ModelSelection) =>
    entryFor(selection)?.models.find((model) => model.slug === selection.model)?.name ??
    selection.model;

  const taken = (selection: ModelSelection, except?: number) =>
    members.some(
      (member, at) =>
        at !== except &&
        member.instanceId === selection.instanceId &&
        member.model === selection.model,
    );
  const nextMember = (): ModelSelection | null => {
    const used = new Set([lead, ...members].map((member) => member.instanceId));
    for (const entry of [...ready.filter((ready) => !used.has(ready.instanceId)), ...ready]) {
      const preferred = getDefaultProviderInstanceModel(providers, entry.instanceId);
      const model = [preferred, ...entry.models.map((candidate) => candidate.slug)].find(
        (slug) => slug !== undefined && !taken(createModelSelection(entry.instanceId, slug)),
      );
      if (model !== undefined) return createModelSelection(entry.instanceId, model);
    }
    return null;
  };
  const candidate = members.length < THREAD_TEAM_MAX_MEMBERS ? nextMember() : null;
  const changed = JSON.stringify(members) !== JSON.stringify(team);

  const save = () => {
    if (!changed) {
      onClose();
      return;
    }
    setSaving(true);
    void onSave(members).then((saved) => {
      setSaving(false);
      if (saved) onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-[42rem]">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2.5">
              <UsersIcon className="size-5" aria-hidden />
              {gt`Team`}
            </span>
          </DialogTitle>
          <DialogDescription>
            {gt`The lead assigns tasks and reviews the team’s work.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            <section className="space-y-2">
              <h3 className="font-medium text-sm">
                {gt({ context: "noun: the agent that leads a team" })`Lead`}
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-picker-accent/20 bg-picker-accent/6 px-3.5 py-3">
                {identity(lead)}
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="truncate font-medium">{modelName(lead)}</span>
                  {leadTraits?.effort && (
                    <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
                      <GaugeIcon className="size-3.5" />
                      {leadTraits.effort}
                    </span>
                  )}
                  {leadTraits?.speedLabel && (
                    <span className="flex items-center gap-1 text-muted-foreground text-xs">
                      <ZapIcon className="size-3.5" />
                      {leadTraits.speedLabel}
                    </span>
                  )}
                </div>
              </div>
              <p className="text-muted-foreground text-xs">
                <T>Change the lead with the composer's model picker.</T>
              </p>
            </section>
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 font-medium text-sm">
                  {gt`Members`}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {members.length}/{THREAD_TEAM_MAX_MEMBERS}
                  </span>
                </h3>
                {candidate && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => setMembers([...members, candidate])}
                  >
                    <PlusIcon />
                    <T>Add member</T>
                  </Button>
                )}
              </div>
              {members.length === 0 ? (
                <p className="rounded-xl border border-dashed p-4 text-center text-muted-foreground text-sm">
                  {ready.length === 0
                    ? gt`No provider is ready. Turn one on in Settings.`
                    : gt`Add the models the lead can hand work to. Each can run on its own account and effort.`}
                </p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-xl border">
                  {members.map((member, index) => (
                    <li
                      key={`${member.instanceId}:${member.model}`}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 py-3 ps-3.5 pe-2 sm:grid-cols-[minmax(11rem,1fr)_minmax(0,auto)_auto]"
                    >
                      {identity(member)}
                      <CrossReviewerPicker
                        className="max-sm:col-span-2 sm:max-w-[26rem] sm:justify-end"
                        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME + " max-w-full"}
                        modelLabel={modelName(member)}
                        getModelDisabledReason={(instanceId, model) =>
                          taken({ instanceId, model }, index) ? gt`Already on this team` : null
                        }
                        environmentId={environmentId}
                        selection={member}
                        instanceEntries={ready}
                        providers={providers}
                        settings={settings}
                        disabled={saving}
                        onChange={(next) => {
                          if (taken(next, index)) return;
                          setMembers(members.map((current, at) => (at === index ? next : current)));
                        }}
                      />
                      <Button
                        className="max-sm:col-start-2 max-sm:row-start-1"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={[
                          gt`Remove member`,
                          entryFor(member)?.displayName ?? member.instanceId,
                          modelName(member),
                        ].join(" ")}
                        disabled={saving}
                        onClick={() => setMembers(members.filter((_, at) => at !== index))}
                      >
                        <XIcon />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={saving || !changed} onClick={save}>
            {saving ? <Spinner /> : null}
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
