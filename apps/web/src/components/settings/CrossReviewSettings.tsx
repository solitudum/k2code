import {
  CrossReviewFilesMode,
  CrossReviewSettingsPatch,
  crossReviewChoices,
  crossReviewChoicesPatch,
  crossReviewersFor,
  isCrossReviewProviderReady,
  type CrossReviewChoices,
  type CrossReviewMaxRounds,
  type CrossReviewScope,
  type CrossReviewSettings,
  type EnvironmentId,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { CrossReviewerPicker, withCrossReviewer } from "../chat/CrossReviewReviewer";
import { PickerProviderName } from "../chat/ModelPickerSidebar";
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
    includeImplementer: "includeImplementer",
    maxRounds: "maxRounds",
    askEachStep: "askEachStep",
  },
  project: {
    reviewers: "auditReviewers",
    includeImplementer: "auditIncludeImplementer",
    maxRounds: "auditMaxRounds",
    askEachStep: "auditAskEachStep",
  },
};

export function CrossReviewSettingsSection() {
  const { scope, connectedEnvironments, environment } = useSettingsScope();
  if (
    scope.kind === "project" ||
    scope.kind === "checkout" ||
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
  const instanceEntries = providerInstanceEntriesFor(providers, allSettings, null).filter((entry) =>
    providers.some(
      (provider) =>
        provider.instanceId === entry.instanceId && isCrossReviewProviderReady(provider),
    ),
  );
  const reviewers = crossReviewersFor(
    providers.filter((provider) =>
      instanceEntries.some((entry) => entry.instanceId === provider.instanceId),
    ),
    null,
    choices.reviewers,
  );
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
        settingField={field("reviewers")}
        mixed={mixed}
        {...setting(audit ? "full-audit-reviewers" : "cross-review-reviewers")}
        description={
          audit ? (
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
          choices.reviewers.length > 0 ? (
            <SettingResetButton
              ariaLabel={defaultModelsLabel}
              tooltip={defaultModelsLabel}
              onClick={() => update({ reviewers: [] })}
            />
          ) : null
        }
      >
        {environmentId === null || mixed ? null : reviewers.length === 0 ? (
          <p className="pb-2 text-muted-foreground text-xs">
            <T>No provider is ready to review. Turn one on in Providers.</T>
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-border/60 pb-1">
            {reviewers.map((reviewer) => {
              const entry = instanceEntries.find(
                (candidate) => candidate.instanceId === reviewer.instanceId,
              );
              if (!entry) return null;
              return (
                <li
                  key={entry.driverKind}
                  className="flex min-h-11 flex-col items-start gap-1.5 py-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4"
                >
                  <span className="flex min-w-0 max-w-full items-center gap-2 text-foreground/80">
                    <PickerProviderName entry={entry} />
                  </span>
                  <CrossReviewerPicker
                    environmentId={environmentId}
                    selection={reviewer}
                    instanceEntries={instanceEntries.filter(
                      (candidate) => candidate.driverKind === entry.driverKind,
                    )}
                    providers={providers}
                    settings={allSettings}
                    className="min-w-0 max-w-full sm:ms-auto sm:justify-end"
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onChange={(next) =>
                      update({ reviewers: withCrossReviewer(choices.reviewers, providers, next) })
                    }
                  />
                </li>
              );
            })}
          </ul>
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
