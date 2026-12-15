import {
  CROSS_REVIEW_MAX_REVIEWERS,
  CrossReviewFilesMode,
  CrossReviewSettingsPatch,
  crossReviewChoices,
  crossReviewChoicesPatch,
  crossReviewersFor,
  isCrossReviewProviderReady,
  sameCrossReviewer,
  type ModelSelection,
  type CrossReviewChoices,
  type CrossReviewMaxRounds,
  type CrossReviewScope,
  type CrossReviewSettings,
  type EnvironmentId,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProjectFalseAlarms } from "../chat/CrossReviewProject";
import { CrossReviewerPicker, withCrossReviewer } from "../chat/CrossReviewReviewer";
import { PickerProviderName } from "../chat/ModelPickerSidebar";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const DEFAULTS = DEFAULT_UNIFIED_SETTINGS.crossReview;
const ROUND_CHOICES: ReadonlyArray<CrossReviewMaxRounds> = [1, 2, 3, 4, 5, "untilClean"];

const FILE_MODE_LABELS: Record<CrossReviewFilesMode, string> = {
  off: msg("Don't save"),
  local: msg("Keep out of git"),
  git: msg("Commit with the project"),
};
const FILE_MODE_DESCRIPTIONS: Record<CrossReviewFilesMode, string> = {
  off: msg("Reviews stay in K2 Code."),
  local: msg("Each review is saved as Markdown in the project. Git ignores it on this machine."),
  git: msg("Each review is saved as Markdown in the project, for git to track."),
};

const isValidPatch = Schema.is(CrossReviewSettingsPatch);

const CHOICE_FIELDS: Record<
  CrossReviewScope,
  Record<keyof CrossReviewChoices, keyof CrossReviewSettings>
> = {
  changes: {
    reviewers: "reviewers",
    reviewerList: "reviewerList",
    includeImplementer: "includeImplementer",
    maxRounds: "maxRounds",
    askEachStep: "askEachStep",
  },
  project: {
    reviewers: "auditReviewers",
    reviewerList: "auditReviewerList",
    includeImplementer: "auditIncludeImplementer",
    maxRounds: "auditMaxRounds",
    askEachStep: "auditAskEachStep",
  },
};

export function CrossReviewSettingsSection() {
  const { scope, connectedEnvironments, environment } = useSettingsScope();
  const gt = useGT();
  if (scope.kind === "project" || scope.kind === "checkout") {
    const members = scope.members.filter((member) =>
      connectedEnvironments.some(
        (candidate) =>
          candidate.environmentId === member.environmentId &&
          candidate.serverConfig?.environment.capabilities.crossReviewRulings === true,
      ),
    );
    if (!members.length) return null;
    return (
      <SettingsSection id="cross-review" title={gt`Cross-review`}>
        {members.map((member) => (
          <div className="space-y-1 p-3" key={member.physicalProjectKey}>
            {members.length > 1 ? (
              <p className="text-xs text-muted-foreground">
                {member.environmentLabel} · {member.workspaceRoot}
              </p>
            ) : null}
            <ProjectFalseAlarms environmentId={member.environmentId} projectId={member.id} />
          </div>
        ))}
      </SettingsSection>
    );
  }
  if (
    connectedEnvironments.length === 0 ||
    connectedEnvironments.some(
      (candidate) => candidate.serverConfig?.environment.capabilities.crossReview !== true,
    )
  )
    return null;
  const environmentId = environment?.environmentId ?? null;
  const auditChoices = connectedEnvironments.every(
    (candidate) => candidate.serverConfig?.environment.capabilities.fullAuditSettings === true,
  );
  return (
    <>
      <CrossReviewChoicesSection environmentId={environmentId} scope="changes" />
      {auditChoices ? (
        <CrossReviewChoicesSection environmentId={environmentId} scope="project" />
      ) : null}
      <ReviewFilesSection />
    </>
  );
}

function CrossReviewChoicesSection({
  environmentId,
  scope,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly scope: CrossReviewScope;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const allSettings = useScopedSettings();
  const choices = crossReviewChoices(allSettings.crossReview, scope);
  const defaults = crossReviewChoices(DEFAULTS, scope);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["crossReview"]);
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environmentId === null ? undefined : providersByEnvironment.get(environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const audit = scope === "project";
  const update = (patch: Partial<CrossReviewChoices>) =>
    updateSettings({ crossReview: crossReviewChoicesPatch(scope, patch) });
  const field = (name: keyof CrossReviewChoices) => CHOICE_FIELDS[scope][name];
  const { environment } = useSettingsScope();
  const supportsLists =
    environment?.serverConfig?.environment.capabilities.crossReviewLists === true;
  const custom = supportsLists && choices.reviewerList !== null;
  const instanceEntries = providerInstanceEntriesFor(providers, allSettings, null).filter(
    (entry) => entry.enabled && isCrossReviewProviderReady(entry.snapshot),
  );
  const reviewers = crossReviewersFor(
    providers.filter((provider) =>
      instanceEntries.some((entry) => entry.instanceId === provider.instanceId),
    ),
    null,
    choices.reviewers,
    supportsLists ? choices.reviewerList : null,
  );
  const taken = (selection: ModelSelection, except?: number) =>
    reviewers.some((reviewer, index) => index !== except && sameCrossReviewer(reviewer, selection));
  const saveList = (list: ReadonlyArray<ModelSelection>) =>
    update({ reviewerList: list.slice(0, CROSS_REVIEW_MAX_REVIEWERS) });
  const first = instanceEntries[0];
  const automaticLabel = gt`Automatic`;
  const customLabel = gt`Custom list`;
  const roundsLabel = (rounds: CrossReviewMaxRounds) =>
    rounds === "untilClean"
      ? audit
        ? gt`Until auditors find nothing new`
        : gt`Until reviewers find nothing new`
      : gt`${plural({ count: rounds }, { one: part`${{ count: rounds }} round`, other: part`${{ count: rounds }} rounds` })}`;
  const defaultModelsLabel = audit
    ? gt`Audit with each provider's default model`
    : gt`Review with each provider's default model`;

  return (
    <SettingsSection
      id={audit ? "full-audit" : "cross-review"}
      title={audit ? gt`Full audit` : gt`Cross-review`}
      description={
        audit
          ? gt`Every agent audits the whole project from scratch, and the thread's agent fixes the findings it agrees with. Start one with Full audit… in a thread's menu, or /audit.`
          : gt`Other agents review what a thread changed, and its agent fixes the findings it agrees with. Start one with Cross-review… in a thread's menu, or /cross-review.`
      }
    >
      <SettingsRow
        serverScoped
        settingKeys={["crossReview"]}
        settingField={[field("reviewers"), field("reviewerList")]}
        mixed={mixed}
        {...setting(audit ? "full-audit-reviewers" : "cross-review-reviewers")}
        control={
          supportsLists && !mixed && environmentId !== null ? (
            <Select
              value={custom ? "custom" : "auto"}
              onValueChange={(value) => {
                if (value === "custom") saveList(reviewers);
                if (value === "auto") update({ reviewerList: null });
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={audit ? gt`Full audit reviewers` : gt`Cross-review reviewers`}
              >
                <SelectValue>{custom ? customLabel : automaticLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="auto">{automaticLabel}</SelectItem>
                <SelectItem value="custom">{customLabel}</SelectItem>
              </SelectPopup>
            </Select>
          ) : null
        }
        description={
          custom ? (
            gt`Choose models from any account. The thread's own model joins only if enabled below and there's room.`
          ) : supportsLists ? (
            gt`One model per other provider. Add or remove a reviewer to save a custom list.`
          ) : audit ? (
            <T>
              The model and effort each provider audits with. A thread's own provider sits out
              unless the next setting is on.
            </T>
          ) : (
            <T>
              The model and effort each provider reviews with. A thread's own provider sits out
              unless the next setting is on.
            </T>
          )
        }
        resetAction={
          choices.reviewers.length > 0 || custom ? (
            <SettingResetButton
              ariaLabel={defaultModelsLabel}
              tooltip={defaultModelsLabel}
              onClick={() =>
                update({ reviewers: [], ...(supportsLists ? { reviewerList: null } : {}) })
              }
            />
          ) : null
        }
      >
        {environmentId !== null && !mixed && (
          <>
            {reviewers.length === 0 ? (
              <p className="pt-2 text-muted-foreground text-xs">
                {first ? (
                  gt`Add a reviewer, or let this thread's model review its own work below.`
                ) : (
                  <T>No provider is ready to review. Turn one on in Providers.</T>
                )}
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-border/60">
                {reviewers.map((reviewer, index) => {
                  const entry = instanceEntries.find(
                    (candidate) => candidate.instanceId === reviewer.instanceId,
                  );
                  const name = entry?.displayName ?? reviewer.instanceId;
                  const modelName =
                    entry?.models.find((model) => model.slug === reviewer.model)?.name ??
                    reviewer.model;
                  return (
                    <li
                      key={JSON.stringify([reviewer.instanceId, reviewer.model])}
                      className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 py-1.5 @min-[32rem]/settings-row:grid-cols-[minmax(7rem,1fr)_minmax(0,auto)_auto]"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-foreground/80">
                        {entry ? (
                          <PickerProviderName entry={entry} />
                        ) : (
                          <span className="truncate">{name}</span>
                        )}
                      </span>
                      <CrossReviewerPicker
                        environmentId={environmentId}
                        selection={reviewer}
                        instanceEntries={
                          custom
                            ? instanceEntries
                            : instanceEntries.filter(
                                (candidate) => candidate.driverKind === entry?.driverKind,
                              )
                        }
                        providers={providers}
                        settings={allSettings}
                        className="col-span-2 @min-[32rem]/settings-row:col-span-1 @min-[32rem]/settings-row:justify-end"
                        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                        {...(!entry
                          ? { modelLabel: gt`${{ model: modelName }} (Unavailable)` }
                          : {})}
                        getModelDisabledReason={(instanceId, model) =>
                          taken({ instanceId, model }, index) ? gt`Already on this team` : null
                        }
                        onChange={(next) => {
                          if (taken(next, index)) return;
                          if (custom)
                            saveList(
                              reviewers.map((current, at) => (at === index ? next : current)),
                            );
                          else
                            update({
                              reviewers: withCrossReviewer(choices.reviewers, providers, next),
                            });
                        }}
                      />
                      {supportsLists && (
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          className="col-start-2 row-start-1 @min-[32rem]/settings-row:col-start-3"
                          aria-label={[gt`Remove reviewer`, name, modelName].join(", ")}
                          onClick={() => saveList(reviewers.filter((_, at) => at !== index))}
                        >
                          <XIcon />
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {supportsLists && (
              <div className="flex items-center gap-2 py-2">
                {first && (
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={first.instanceId}
                    instanceEntries={instanceEntries}
                    model=""
                    lockedProvider={null}
                    modelOptionsByInstance={getCustomModelOptionsByInstance(allSettings, providers)}
                    isComposerOwned={false}
                    triggerLabel={gt`Add reviewer`}
                    triggerSuffix={<PlusIcon className="size-3.5" />}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    disabled={reviewers.length >= CROSS_REVIEW_MAX_REVIEWERS}
                    getModelDisabledReason={(instanceId, model) =>
                      taken({ instanceId, model }) ? gt`Already on this team` : null
                    }
                    onInstanceModelChange={(instanceId, model) => {
                      const next = createModelSelection(instanceId, model);
                      if (!taken(next)) saveList([...reviewers, next]);
                    }}
                  />
                )}
                <span className="text-muted-foreground text-xs tabular-nums">
                  {Math.min(reviewers.length, CROSS_REVIEW_MAX_REVIEWERS)}/
                  {CROSS_REVIEW_MAX_REVIEWERS}
                </span>
              </div>
            )}
          </>
        )}
      </SettingsRow>
      <SettingsRow
        serverScoped
        settingKeys={["crossReview"]}
        settingField={field("includeImplementer")}
        mixed={mixed}
        {...setting(audit ? "full-audit-include-implementer" : "cross-review-include-implementer")}
        description={
          audit ? (
            <T>
              The thread's own model also audits, in a thread of its own, so its findings sit beside
              everyone else's.
            </T>
          ) : (
            <T>
              The thread's own model also reviews, in a thread of its own, so it reads the change
              without its earlier reasoning.
            </T>
          )
        }
        control={
          <ScopedSwitch
            settingKeys={["crossReview"]}
            checked={choices.includeImplementer}
            onCheckedChange={(includeImplementer) => update({ includeImplementer })}
            aria-label={
              audit
                ? gt`Also audit with the thread's model`
                : gt`Also review with the thread's model`
            }
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["crossReview"]}
        settingField={field("maxRounds")}
        mixed={mixed}
        {...setting(audit ? "full-audit-rounds" : "cross-review-rounds")}
        description={
          audit ? (
            <T>
              How many times auditors look again after the agent applies their findings. Later
              rounds review only the fixes.
            </T>
          ) : (
            <T>
              How many times reviewers look again after the agent applies their findings. A
              cross-review also ends when they find nothing new.
            </T>
          )
        }
        resetAction={
          choices.maxRounds !== defaults.maxRounds ? (
            <SettingResetButton
              ariaLabel={
                audit
                  ? gt`Reset full audit rounds to default`
                  : gt`Reset cross-review rounds to default`
              }
              onClick={() => update({ maxRounds: defaults.maxRounds })}
            />
          ) : null
        }
        control={
          <Select
            value={mixed ? null : String(choices.maxRounds)}
            onValueChange={(value) => {
              const choice = ROUND_CHOICES.find((candidate) => String(candidate) === value);
              if (choice !== undefined) update({ maxRounds: choice });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-auto" aria-label={gt`Rounds`}>
              <SelectValue>{mixed ? gt`Mixed` : roundsLabel(choices.maxRounds)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {ROUND_CHOICES.map((choice) => (
                <SelectItem key={choice} hideIndicator value={String(choice)}>
                  {roundsLabel(choice)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["crossReview"]}
        settingField={field("askEachStep")}
        mixed={mixed}
        {...setting(audit ? "full-audit-ask-each-step" : "cross-review-ask-each-step")}
        description={
          audit ? (
            <T>
              Pause when audits come in and after each round, so you choose which findings reach the
              agent and whether to audit again.
            </T>
          ) : (
            <T>
              Pause when reviews come in and after each round, so you choose which findings reach
              the agent and whether to review again.
            </T>
          )
        }
        control={
          <ScopedSwitch
            settingKeys={["crossReview"]}
            checked={choices.askEachStep}
            onCheckedChange={(askEachStep) => update({ askEachStep })}
            aria-label={audit ? gt`Ask before each full audit step` : gt`Ask before each step`}
          />
        }
      />
    </SettingsSection>
  );
}

function ReviewFilesSection() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings().crossReview;
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["crossReview"]);
  const update = (patch: CrossReviewSettingsPatch) => updateSettings({ crossReview: patch });
  return (
    <SettingsSection
      id="review-files"
      title={gt`Review files`}
      description={gt`Where cross-reviews and full audits keep their reports.`}
    >
      <SettingsRow
        serverScoped
        settingKeys={["crossReview"]}
        settingField="files"
        mixed={mixed}
        {...setting("cross-review-files")}
        description={m(FILE_MODE_DESCRIPTIONS[settings.files])}
        resetAction={
          settings.files !== DEFAULTS.files ? (
            <SettingResetButton
              ariaLabel={gt`Reset review files to default`}
              onClick={() => update({ files: DEFAULTS.files })}
            />
          ) : null
        }
        control={
          <Select
            value={mixed ? null : settings.files}
            onValueChange={(files) => {
              if (files !== null) update({ files });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-auto" aria-label={gt`Review files`}>
              <SelectValue>
                {(files: CrossReviewFilesMode | null) =>
                  files === null ? gt`Mixed` : m(FILE_MODE_LABELS[files])
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {CrossReviewFilesMode.literals.map((files) => (
                <SelectItem key={files} hideIndicator value={files}>
                  {m(FILE_MODE_LABELS[files])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {settings.files === "off" ? null : (
        <ReviewFolderRow
          key={settings.folder}
          folder={settings.folder}
          mixed={mixed}
          onCommit={(folder) => update({ folder })}
        />
      )}
    </SettingsSection>
  );
}

function ReviewFolderRow(props: {
  readonly folder: string;
  readonly mixed: boolean;
  readonly onCommit: (folder: string) => void;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const [draft, setDraft] = useState(props.folder);
  const trimmed = draft.trim();
  const valid = isValidPatch({ folder: trimmed });
  const commit = () => {
    if (trimmed === props.folder) return;
    if (valid) props.onCommit(trimmed);
    else setDraft(props.folder);
  };
  return (
    <SettingsRow
      serverScoped
      settingKeys={["crossReview"]}
      settingField="folder"
      mixed={props.mixed}
      {...setting("cross-review-folder")}
      description={
        valid
          ? gt`A path inside the project. Each cross-review gets a folder of its own here.`
          : gt`Use a path inside the project, such as docs/reviews.`
      }
      resetAction={
        props.folder !== DEFAULTS.folder ? (
          <SettingResetButton
            ariaLabel={gt`Reset review folder to default`}
            onClick={() => props.onCommit(DEFAULTS.folder)}
          />
        ) : null
      }
      control={
        <Input
          size="sm"
          className="w-full sm:w-48"
          value={draft}
          aria-invalid={!valid}
          aria-label={gt`Review folder`}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) commit();
          }}
        />
      }
    />
  );
}
