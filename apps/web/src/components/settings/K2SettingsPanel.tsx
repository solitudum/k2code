import { Link, useLocation } from "@tanstack/react-router";
import {
  defaultInstanceIdForDriver,
  ProviderInstanceId,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { HANDS_FREE_DELAYS, DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { handsFreeCopy } from "@t3tools/client-runtime/voice-input";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, SearchIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import {
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "../chat/threadDetailsItems";
import { Button } from "../ui/button";
import { useSidebarStageBackdropVariant } from "../SidebarStageBackdrop";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { AutoCompactDefaultsRow } from "./AutoCompactDefaultsSettings";
import { CrossReviewSettingsSection } from "./CrossReviewSettings";
import { ProjectStandardsSettings } from "./ProjectStandardsSettings";
import { MaintenanceSettings } from "./ScheduledTasksSettings";
import { ScopedSwitch } from "./ScopedSwitch";
import { FinishedSubagentsRow } from "./StorageSettings";
import { WorktreeDiskCleanerSection } from "./WorktreeDiskCleaner";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  handoffDescription,
  k2Descriptions,
  k2Groups,
  K2_SEARCH_ITEMS,
  type K2SettingId,
} from "./k2Settings";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSearchTarget,
  SettingsSection,
} from "./settingsLayout";
import { searchSettings, useSearchableSetting, type SettingsPath } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const detailItems = THREAD_DETAILS_ITEMS.filter(
  (item) => item.id === "tokens" || item.id === "canvas",
);

function DetailRows({ matches }: { matches: (id: K2SettingId) => boolean }) {
  const visibility = useClientSettings(resolveThreadDetailsVisibility);
  const setting = useSearchableSetting();
  const m = useMessages();
  return detailItems.map((item) => {
    const id = `thread-${item.id}` as const;
    if (!matches(id)) return null;
    return (
      <SettingsRow
        key={id}
        {...setting(id)}
        description={m(k2Descriptions[item.id])}
        control={
          <Switch
            checked={visibility[item.id]}
            aria-label={m(item.label)}
            onCheckedChange={(checked) =>
              updateClientSettings({
                threadDetailsItems: setThreadDetailsItem(getClientSettings(), item, checked),
              })
            }
          />
        }
      />
    );
  });
}

function SettingsLink({
  to,
  hash,
  label,
  ariaLabel,
  instanceId,
}: {
  to: SettingsPath | "/settings/recipes";
  hash?: string;
  label: string;
  ariaLabel?: string;
  instanceId?: ProviderInstanceId;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      aria-label={ariaLabel}
      render={
        <Link
          to={to}
          search={instanceId ? { instanceId } : {}}
          hash={instanceId ? `provider-instance-${instanceId}-runtime` : (hash ?? "")}
          hashScrollIntoView={false}
        />
      }
    >
      <span className="max-w-40 truncate">{label}</span>
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}

function RuntimeLinks({
  driver,
  label,
}: {
  driver: "codex" | "antigravity" | "claudeAgent";
  label: string;
}) {
  const { environment } = useSettingsScope();
  const instances = environment?.serverConfig?.settings.providerInstances ?? {};
  const defaultId = defaultInstanceIdForDriver(ProviderDriverKind.make(driver));
  const ids = Object.keys(instances)
    .map((id) => ProviderInstanceId.make(id))
    .filter((id) => id !== defaultId && instances[id]?.driver === driver);
  if (!instances[defaultId] || instances[defaultId]?.driver === driver) ids.unshift(defaultId);
  return ids.map((id) => (
    <SettingsLink
      key={id}
      to="/settings/providers"
      instanceId={id}
      label={instances[id]?.displayName?.trim() || (id === defaultId ? label : id)}
    />
  ));
}

function BlurAccountEmailsRow() {
  const setting = useSearchableSetting();
  const blurAccountEmails = useClientSettings((s) => s.blurAccountEmails);
  const m = useMessages();
  const row = setting("blur-account-emails");
  return (
    <SettingsRow
      {...row}
      description={m(k2Descriptions.blurEmails)}
      control={
        <Switch
          checked={blurAccountEmails}
          aria-label={row.title}
          onCheckedChange={(checked) =>
            void updateClientSettings({ blurAccountEmails: Boolean(checked) })
          }
        />
      }
    />
  );
}

const AUTO_SETTLE_RULE_KEYS = ["sidebarAutoSettleOnMerge", "sidebarAutoSettleAfterDays"] as const;

/** One switch over both automatic rules, which Threads settings tunes one by one. */
function AutoSettleRow() {
  const setting = useSearchableSetting();
  const { sidebarAutoSettleOnMerge, sidebarAutoSettleAfterDays } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const m = useMessages();
  const row = setting("auto-settle-threads");
  return (
    <SettingsRow
      serverScoped
      {...row}
      description={m(k2Descriptions.autoSettle)}
      settingKeys={AUTO_SETTLE_RULE_KEYS}
      control={
        <ScopedSwitch
          settingKeys={AUTO_SETTLE_RULE_KEYS}
          checked={sidebarAutoSettleOnMerge || sidebarAutoSettleAfterDays !== null}
          onCheckedChange={(checked) =>
            updateSettings(
              checked
                ? {
                    sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
                    sidebarAutoSettleAfterDays: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
                  }
                : { sidebarAutoSettleOnMerge: false, sidebarAutoSettleAfterDays: null },
            )
          }
          aria-label={row.title}
        />
      }
    />
  );
}

function LatestModelRow() {
  const setting = useSearchableSetting();
  const { defaultModelFollowsLatest } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const m = useMessages();
  const row = setting("latest-default-model");
  return (
    <SettingsRow
      serverScoped
      {...row}
      description={m(k2Descriptions.latestModel)}
      settingKeys={["defaultModelFollowsLatest"]}
      control={
        <ScopedSwitch
          settingKeys={["defaultModelFollowsLatest"]}
          checked={defaultModelFollowsLatest}
          onCheckedChange={(checked) =>
            updateSettings({ defaultModelFollowsLatest: Boolean(checked) })
          }
          aria-label={row.title}
        />
      }
    />
  );
}

function HandoffRow() {
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsRow
      serverScoped
      {...setting("auto-handoff-limited-leads")}
      description={m(handoffDescription)}
      settingKeys={["autoHandoffLimitedLeads"]}
      control={
        <ScopedSwitch
          settingKeys={["autoHandoffLimitedLeads"]}
          checked={settings.autoHandoffLimitedLeads}
          onCheckedChange={(checked) =>
            updateSettings({ autoHandoffLimitedLeads: Boolean(checked) })
          }
          aria-label={gt`Switch models at usage limits`}
        />
      }
    />
  );
}

function HandsFreeSettings() {
  const setting = useSearchableSetting();
  const silence = useClientSettings((s) => s.handsFree.silenceMs);
  const messages = useMessages();
  return (
    <SettingsSection
      id="voice-hands-free"
      title={messages(handsFreeCopy.name)}
      description={messages(k2Groups.voice.description)}
    >
      <SettingsRow
        {...setting("hands-free-delay")}
        title={messages(handsFreeCopy.delay)}
        control={
          <Select
            value={String(silence)}
            onValueChange={(value) => {
              const silenceMs = HANDS_FREE_DELAYS.find((delay) => String(delay) === value);
              if (silenceMs) void updateClientSettings({ handsFree: { silenceMs } });
            }}
          >
            <SelectTrigger size="sm" aria-label={messages(handsFreeCopy.delay)}>
              <SelectValue>{silence} ms</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {HANDS_FREE_DELAYS.map((delay) => (
                <SelectItem key={delay} value={String(delay)}>
                  {delay} ms
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

const targetFallbacks = {
  "project-false-alarms": "cross-review",
  "cross-review-folder": "cross-review-files",
};

export function K2SettingsPanel() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const { connectedEnvironments, scope } = useSettingsScope();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const target = useLocation({ select: (location) => location.hash });
  // A sidebar or command palette jump must reveal a row hidden by the local filter.
  const [lastTarget, setLastTarget] = useState(target);
  if (lastTarget !== target) {
    setLastTarget(target);
    if (target) setQuery("");
  }
  const mist = useSidebarStageBackdropVariant("artwork") === "mist";
  const project = scope.kind === "project" || scope.kind === "checkout";
  const capabilities = connectedEnvironments.map((e) => e.serverConfig?.environment.capabilities);
  const connected = capabilities.length > 0;
  const reviews = connected && !project && capabilities.every((c) => c?.crossReview);
  const supportsAutoCompactDefaults =
    connected && capabilities.every((c) => c?.autoCompactDefaults === true);
  // A project that inherits its default model follows the environment's switch.
  const ownsDefaultModel = useScopedSettingSource(["defaultModelSelection"]) === "project";
  const available = K2_SEARCH_ITEMS.filter((item) => {
    if (item.id === "k2") return false;
    if (item.id === "latest-default-model")
      return (
        connected &&
        capabilities.every((c) => c?.latestDefaultModel) &&
        (!project || ownsDefaultModel)
      );
    if (item.id === "delete-finished-subagents")
      return connected && !project && capabilities.every((c) => c?.subagentCleanup);
    if (item.id === "storage-worktree-disk-cleaner")
      return capabilities.some((c) => c?.worktreeDiskScan);
    if (item.id === "k2-mist") return mist;
    if (item.id === "project-false-alarms")
      return project && capabilities.some((c) => c?.crossReviewRulings);
    if (item.id === "project-standards") return capabilities.some((c) => c?.projectStandards);
    if (item.id === "maintenance-tasks") return capabilities.some((c) => c?.maintenance);
    if (item.id === "recipes") return capabilities.some((c) => c?.recipes);
    if ("crossReviewOnly" in item) return reviews;
    if ("fullAuditSettingsOnly" in item)
      return reviews && capabilities.every((c) => c?.fullAuditSettings);
    if (
      "environmentOnly" in item ||
      "providerSettingsOnly" in item ||
      "requiresThreadAutoSettlement" in item
    )
      return connected;
    return true;
  });
  const results = query.trim() ? searchSettings(query, available, m) : available;
  const ids = new Set<string>(results.map((item) => item.id));
  const matches = (id: K2SettingId) => ids.has(id);
  const heading = (group: keyof typeof k2Groups) => ({
    title: m(k2Groups[group].title),
    description: m(k2Groups[group].description),
  });
  const files = useScopedSettings().crossReview.files;

  return (
    <SettingsPageContainer
      searchTargetFallbacks={
        files === "off" ? targetFallbacks : { "project-false-alarms": "cross-review" }
      }
    >
      <SettingsSearchTarget id="k2">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={input}
            value={query}
            placeholder={gt`Search K2 Code settings`}
            aria-label={gt`Search K2 Code settings`}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query && (
            <InputGroupAddon align="inline-end">
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Clear settings search`}
                onClick={() => {
                  setQuery("");
                  input.current?.focus();
                }}
              >
                <XIcon />
              </Button>
            </InputGroupAddon>
          )}
        </InputGroup>
      </SettingsSearchTarget>
      {!results.length && (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">
          <T>No settings found</T>
        </p>
      )}

      {(matches("thread-tokens") || matches("thread-canvas")) && (
        <SettingsSection {...heading("details")}>
          <DetailRows matches={matches} />
        </SettingsSection>
      )}

      {(matches("auto-settle-threads") || matches("latest-default-model")) && (
        <SettingsSection {...heading("threads")}>
          {matches("auto-settle-threads") && <AutoSettleRow />}
          {matches("latest-default-model") && <LatestModelRow />}
        </SettingsSection>
      )}

      {(matches("auto-handoff-limited-leads") || matches("k2-fallback")) && (
        <SettingsSection {...heading("limits")}>
          {matches("auto-handoff-limited-leads") && <HandoffRow />}
          {matches("k2-fallback") && (
            <SettingsRow
              {...setting("k2-fallback")}
              description={m(k2Descriptions.fallback)}
              control={
                <SettingsLink to="/settings/threads" hash="fallback-model" label={gt`Threads`} />
              }
            />
          )}
        </SettingsSection>
      )}

      {(matches("k2-accounts") ||
        matches("blur-account-emails") ||
        matches("auto-compact-after") ||
        matches("use-api-credits")) && (
        <SettingsSection {...heading("providers")}>
          {matches("k2-accounts") && (
            <SettingsRow
              {...setting("k2-accounts")}
              description={m(k2Descriptions.accounts)}
              control={<SettingsLink to="/settings/providers" label={gt`Providers`} />}
            />
          )}
          {matches("blur-account-emails") && <BlurAccountEmailsRow />}
          {matches("auto-compact-after") &&
            (supportsAutoCompactDefaults ? (
              <AutoCompactDefaultsRow />
            ) : (
              <SettingsRow
                {...setting("auto-compact-after")}
                description={gt`Set the context limit for each Antigravity, Codex, or Claude account in Launch settings.`}
                control={
                  <div className="flex max-w-64 flex-wrap gap-1.5">
                    <RuntimeLinks label="Antigravity" driver="antigravity" />
                    <RuntimeLinks label="Codex" driver="codex" />
                    <RuntimeLinks label="Claude" driver="claudeAgent" />
                  </div>
                }
              />
            ))}
          {matches("use-api-credits") && (
            <SettingsRow
              {...setting("use-api-credits")}
              description={m(k2Descriptions.credits)}
              control={
                <div className="flex max-w-64 flex-wrap gap-1.5">
                  <RuntimeLinks label="Claude" driver="claudeAgent" />
                </div>
              }
            />
          )}
        </SettingsSection>
      )}

      {matches("hands-free-delay") && <HandsFreeSettings />}
      {(matches("recipes") || matches("k2-scheduled-tasks")) && (
        <SettingsSection {...heading("automation")}>
          {matches("recipes") && (
            <SettingsRow
              {...setting("recipes")}
              description={m(k2Descriptions.recipes)}
              control={
                <SettingsLink to="/settings/recipes" label={gt`Open`} ariaLabel={gt`Recipes`} />
              }
            />
          )}
          {matches("k2-scheduled-tasks") && (
            <SettingsRow
              {...setting("k2-scheduled-tasks")}
              description={m(k2Descriptions.scheduled)}
              control={
                <SettingsLink
                  to="/settings/scheduled-tasks"
                  label={gt`Open`}
                  ariaLabel={gt`Scheduled tasks`}
                />
              }
            />
          )}
        </SettingsSection>
      )}
      {matches("delete-finished-subagents") && (
        <SettingsSection {...heading("storage")}>
          <FinishedSubagentsRow />
        </SettingsSection>
      )}
      {matches("storage-worktree-disk-cleaner") && <WorktreeDiskCleanerSection />}
      {(matches("k2-thread-groups") ||
        matches("k2-mist") ||
        matches("k2-team") ||
        matches("k2-shortcuts")) && (
        <SettingsSection {...heading("related")}>
          {matches("k2-thread-groups") && (
            <SettingsRow
              {...setting("k2-thread-groups")}
              description={m(k2Descriptions.groups)}
              control={<SettingsLink to="/settings/labs" hash="thread-groups" label={gt`Labs`} />}
            />
          )}
          {matches("k2-mist") && (
            <SettingsRow
              {...setting("k2-mist")}
              description={m(k2Descriptions.mist)}
              control={
                <SettingsLink
                  to="/settings/appearance"
                  hash="appearance-interface"
                  label={gt`Appearance`}
                />
              }
            />
          )}
          {matches("k2-team") && (
            <SettingsRow {...setting("k2-team")} description={m(k2Descriptions.team)} />
          )}
          {matches("k2-shortcuts") && (
            <SettingsRow
              {...setting("k2-shortcuts")}
              description={m(k2Descriptions.shortcuts)}
              control={<SettingsLink to="/settings/keybindings" label={gt`Keybindings`} />}
            />
          )}
        </SettingsSection>
      )}
      <CrossReviewSettingsSection matches={matches} />
      <ProjectStandardsSettings hidden={!matches("project-standards")} />
      <MaintenanceSettings hidden={!matches("maintenance-tasks")} />
    </SettingsPageContainer>
  );
}
