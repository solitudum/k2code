import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  WorktreeDiskItem,
  WorktreeDiskItemStatus,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { useId, useRef, useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import type { ResolvedSettingsScope } from "./settingsScope";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";

interface WorktreeScanTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId | null;
}

interface ScopedWorktreeDiskItem {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly item: WorktreeDiskItem;
}

interface ScanSnapshot {
  readonly scopeKey: string;
  readonly scannedAt: string;
  readonly items: ReadonlyArray<ScopedWorktreeDiskItem>;
}

interface SelectionState {
  readonly scopeKey: string;
  readonly keys: ReadonlySet<string>;
}

const EMPTY_SELECTED_KEYS: ReadonlySet<string> = new Set();

const STATUS_LABELS: Readonly<Record<WorktreeDiskItemStatus, string | Msg>> = {
  active: msg({ context: "worktree disk status badge" })`Active`,
  dirty: msg({ context: "worktree disk status badge" })`Dirty`,
  merged: msg({ context: "worktree disk status badge" })`Merged`,
  orphaned: msg({ context: "worktree disk status badge" })`Orphaned`,
  idle: msg({ context: "worktree disk status badge" })`Idle`,
};

const STATUS_BADGE_VARIANTS = {
  active: "info",
  dirty: "warning",
  merged: "success",
  orphaned: "secondary",
  idle: "outline",
} as const satisfies Record<
  WorktreeDiskItemStatus,
  "info" | "warning" | "success" | "secondary" | "outline"
>;

const worktreeScanPermissionsAtom = environmentAtomList(
  "web-worktree-disk-scan-permissions",
  serverEnvironment.scanWorktrees.permissionAtom,
);

const worktreeRemovePermissionsAtom = environmentAtomList(
  "web-worktree-disk-remove-permissions",
  serverEnvironment.removeWorktrees.permissionAtom,
);

function worktreeItemKey(environmentId: EnvironmentId, path: string): string {
  return `${environmentId}\0${path}`;
}

function buildWorktreeScanTargets(
  scope: Pick<ResolvedSettingsScope, "kind">,
  connectedEnvironments: ReadonlyArray<
    Pick<EnvironmentPresentation, "environmentId" | "label" | "displayUrl" | "serverConfig">
  >,
  targets: ReadonlyArray<Pick<ScopedSettingsTarget, "environmentId" | "projectId">>,
): ReadonlyArray<WorktreeScanTarget> {
  const supportedEnvironments = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.worktreeDiskScan === true,
  );
  const supportedById = new Map(
    supportedEnvironments.map((environment) => [environment.environmentId, environment]),
  );

  if (scope.kind === "project" || scope.kind === "checkout") {
    const seen = new Set<string>();
    const result: Array<WorktreeScanTarget> = [];
    for (const target of targets) {
      const environment = supportedById.get(target.environmentId);
      if (!environment) continue;
      const key = `${target.environmentId}\0${target.projectId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        key,
        environmentId: target.environmentId,
        environmentLabel: settingsScopeEnvironmentLabel(environment, connectedEnvironments),
        projectId: target.projectId,
      });
    }
    return result;
  }

  return supportedEnvironments.map((environment) => ({
    key: `${environment.environmentId}\0`,
    environmentId: environment.environmentId,
    environmentLabel: settingsScopeEnvironmentLabel(environment, connectedEnvironments),
    projectId: null,
  }));
}

function compareScopedWorktreeItems(
  left: ScopedWorktreeDiskItem,
  right: ScopedWorktreeDiskItem,
): number {
  if (left.item.safeToRemove !== right.item.safeToRemove) {
    return left.item.safeToRemove ? -1 : 1;
  }
  const bytesDiff = (right.item.bytes ?? -1) - (left.item.bytes ?? -1);
  if (bytesDiff !== 0) return bytesDiff;
  const pathDiff = left.item.path.localeCompare(right.item.path);
  if (pathDiff !== 0) return pathDiff;
  return left.environmentLabel.localeCompare(right.environmentLabel);
}

function commandFailureDescription(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  resolve: MessageResolver,
  fallback: string,
): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? (thrownErrorMessage(error, resolve) ?? error.message) : fallback;
}

function WorktreeDiskItemRow({
  entry,
  checked,
  disabled,
  showEnvironmentLabel,
  onToggle,
}: {
  readonly entry: ScopedWorktreeDiskItem;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly showEnvironmentLabel: boolean;
  readonly onToggle: (checked: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const checkboxId = useId();
  const { item } = entry;
  const hasMetadata =
    item.projectTitle !== null || item.branch !== null || item.threadTitle !== null;

  return (
    <div className="flex items-start gap-3 px-3 py-3 sm:px-4">
      <div className="shrink-0 pt-0.5">
        <Checkbox
          id={checkboxId}
          checked={checked}
          disabled={disabled}
          aria-label={gt`Select ${{ name: item.name }}`}
          onCheckedChange={(next) => onToggle(next === true)}
        />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <label
            htmlFor={checkboxId}
            className={cn(
              "min-w-0 text-sm font-medium text-foreground wrap-anywhere",
              disabled ? "opacity-64" : "cursor-pointer",
            )}
          >
            {item.name}
          </label>
          <Badge size="sm" variant={STATUS_BADGE_VARIANTS[item.status]}>
            {messages(STATUS_LABELS[item.status])}
          </Badge>
          {showEnvironmentLabel ? (
            <Badge size="sm" variant="outline">
              {entry.environmentLabel}
            </Badge>
          ) : null}
        </div>
        {item.reason ? (
          <p className="text-xs text-muted-foreground wrap-anywhere select-text">{item.reason}</p>
        ) : null}
        {hasMetadata ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {item.projectTitle ? (
              <span className="wrap-anywhere select-text">
                <T>
                  Project: <Var>{item.projectTitle}</Var>
                </T>
              </span>
            ) : null}
            {item.branch ? (
              <span className="wrap-anywhere select-text">
                <T>
                  Branch:{" "}
                  <code className="font-mono text-foreground/80">
                    <Var>{item.branch}</Var>
                  </code>
                </T>
              </span>
            ) : null}
            {item.threadTitle ? (
              <span className="wrap-anywhere select-text">
                <T>
                  Thread: <Var>{item.threadTitle}</Var>
                </T>
              </span>
            ) : null}
          </div>
        ) : null}
        <code className="block font-mono text-xs text-muted-foreground/80 wrap-anywhere select-text">
          {item.path}
        </code>
      </div>
      <div className="shrink-0 pt-0.5 text-right">
        <span
          className={cn(
            "text-xs tabular-nums",
            item.bytes !== null ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {item.bytes !== null ? formatBytes(item.bytes) : gt`Unknown size`}
        </span>
      </div>
    </div>
  );
}

export function WorktreeDiskCleanerSection({
  searchable = true,
}: {
  readonly searchable?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const deleteBranchesId = useId();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const scanWorktrees = useAtomCommand(serverEnvironment.scanWorktrees);
  const removeWorktrees = useAtomCommand(serverEnvironment.removeWorktrees);
  const scanRequestIdRef = useRef(0);
  const [scanSnapshot, setScanSnapshot] = useState<ScanSnapshot | null>(null);
  const [selection, setSelection] = useState<SelectionState>(() => ({
    scopeKey: "",
    keys: EMPTY_SELECTED_KEYS,
  }));
  const [scanningScopeKey, setScanningScopeKey] = useState<string | null>(null);
  const [removingScopeKey, setRemovingScopeKey] = useState<string | null>(null);
  const [confirmScopeKey, setConfirmScopeKey] = useState<string | null>(null);
  const [deleteBranchesState, setDeleteBranchesState] = useState<{
    readonly scopeKey: string;
    readonly enabled: boolean;
  }>({ scopeKey: "", enabled: false });

  const scanTargets = buildWorktreeScanTargets(scope, connectedEnvironments, targets);
  const supportedEnvironmentIds = Array.from(
    new Set(scanTargets.map((target) => target.environmentId)),
  );
  const supportedEnvironmentKey = environmentIdsKey(supportedEnvironmentIds);
  const scanPermissions = useAtomValue(worktreeScanPermissionsAtom(supportedEnvironmentKey));
  const removePermissions = useAtomValue(worktreeRemovePermissionsAtom(supportedEnvironmentKey));

  if (scanTargets.length === 0) return null;

  const scopeKey = `${scope.kind}:${scanTargets.map((target) => target.key).join("\n")}`;
  const canScanByEnvironment = new Map(
    supportedEnvironmentIds.map((environmentId, index) => [
      environmentId,
      scanPermissions[index] === true,
    ]),
  );
  const canRemoveByEnvironment = new Map(
    supportedEnvironmentIds.map((environmentId, index) => [
      environmentId,
      removePermissions[index] === true,
    ]),
  );

  const anyCanScan = supportedEnvironmentIds.some(
    (environmentId) => canScanByEnvironment.get(environmentId) === true,
  );
  const anyCanRemove = supportedEnvironmentIds.some(
    (environmentId) => canRemoveByEnvironment.get(environmentId) === true,
  );
  const showEnvironmentLabel = supportedEnvironmentIds.length > 1;
  const activeScan = scanSnapshot?.scopeKey === scopeKey ? scanSnapshot : null;
  const scannedItems = activeScan?.items ?? [];
  const selectedKeys = selection.scopeKey === scopeKey ? selection.keys : EMPTY_SELECTED_KEYS;
  const isScanning = scanningScopeKey === scopeKey;
  const isRemoving = removingScopeKey === scopeKey;
  const confirmOpen = confirmScopeKey === scopeKey;
  const deleteMergedBranches =
    deleteBranchesState.scopeKey === scopeKey && deleteBranchesState.enabled;

  let totalBytes = 0;
  let reclaimableBytes = 0;
  const selectableSafeKeys: Array<string> = [];
  const selectedItems: Array<ScopedWorktreeDiskItem> = [];
  let selectedKnownBytes = 0;
  let selectedHasKnownBytes = false;
  let dirtySelectedCount = 0;
  let mergedSelectedCount = 0;

  for (const entry of scannedItems) {
    if (entry.item.bytes !== null) {
      totalBytes += entry.item.bytes;
      if (entry.item.safeToRemove) {
        reclaimableBytes += entry.item.bytes;
      }
    }
    const removable =
      entry.item.status !== "active" && canRemoveByEnvironment.get(entry.environmentId) === true;
    if (removable && entry.item.safeToRemove) {
      selectableSafeKeys.push(entry.key);
    }
    if (removable && selectedKeys.has(entry.key)) {
      selectedItems.push(entry);
      if (entry.item.bytes !== null) {
        selectedKnownBytes += entry.item.bytes;
        selectedHasKnownBytes = true;
      }
      if (entry.item.status === "dirty") {
        dirtySelectedCount += 1;
      }
      if (entry.item.branchMerged) {
        mergedSelectedCount += 1;
      }
    }
  }

  const toggleItemSelection = (key: string, checked: boolean) => {
    setSelection((current) => {
      const next = new Set(current.scopeKey === scopeKey ? current.keys : EMPTY_SELECTED_KEYS);
      if (checked) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return { scopeKey, keys: next };
    });
  };

  const handleScan = async () => {
    if (isScanning || isRemoving || !anyCanScan) return;
    const allowedTargets = scanTargets.filter(
      (target) => canScanByEnvironment.get(target.environmentId) === true,
    );
    if (allowedTargets.length === 0) return;

    const requestId = scanRequestIdRef.current + 1;
    scanRequestIdRef.current = requestId;
    const requestScopeKey = scopeKey;
    setScanningScopeKey(requestScopeKey);
    setConfirmScopeKey((current) => (current === requestScopeKey ? null : current));

    const results = await Promise.all(
      allowedTargets.map(async (target) => ({
        target,
        result: await scanWorktrees({
          environmentId: target.environmentId,
          input: target.projectId !== null ? { projectId: target.projectId } : {},
        }),
      })),
    );

    setScanningScopeKey((current) => (current === requestScopeKey ? null : current));
    if (scanRequestIdRef.current !== requestId) return;

    const itemsByKey = new Map<string, ScopedWorktreeDiskItem>();
    let succeededCount = 0;
    let scannedAt = "";

    for (const { target, result } of results) {
      if (result._tag === "Success") {
        succeededCount += 1;
        if (result.value.scannedAt > scannedAt) {
          scannedAt = result.value.scannedAt;
        }
        for (const item of result.value.items) {
          const key = worktreeItemKey(target.environmentId, item.path);
          if (!itemsByKey.has(key)) {
            itemsByKey.set(key, {
              key,
              environmentId: target.environmentId,
              environmentLabel: target.environmentLabel,
              item,
            });
          }
        }
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not scan worktrees on ${{ environment: target.environmentLabel }}`,
          description: commandFailureDescription(result, messages, gt`An error occurred.`),
        });
      }
    }

    if (succeededCount > 0) {
      const mergedItems = Array.from(itemsByKey.values()).toSorted(compareScopedWorktreeItems);
      setScanSnapshot({
        scopeKey: requestScopeKey,
        scannedAt,
        items: mergedItems,
      });
      setSelection({ scopeKey: requestScopeKey, keys: EMPTY_SELECTED_KEYS });
    }
  };

  const handleRemove = async () => {
    if (isRemoving || selectedItems.length === 0) return;

    const requestScopeKey = scopeKey;
    const groupedByEnvironment = new Map<
      EnvironmentId,
      {
        readonly environmentLabel: string;
        readonly items: Array<ScopedWorktreeDiskItem>;
      }
    >();
    for (const entry of selectedItems) {
      const existing = groupedByEnvironment.get(entry.environmentId);
      if (existing) {
        existing.items.push(entry);
      } else {
        groupedByEnvironment.set(entry.environmentId, {
          environmentLabel: entry.environmentLabel,
          items: [entry],
        });
      }
    }
    if (groupedByEnvironment.size === 0) return;

    setConfirmScopeKey(null);
    setRemovingScopeKey(requestScopeKey);

    const batches = Array.from(groupedByEnvironment.entries()).flatMap(([environmentId, group]) => {
      const normalPaths: Array<string> = [];
      const forcedPaths: Array<string> = [];
      for (const { item } of group.items) {
        if (item.status === "dirty" || (!item.isGitWorktree && item.status !== "orphaned")) {
          forcedPaths.push(item.path);
        } else {
          normalPaths.push(item.path);
        }
      }
      return [
        ...(normalPaths.length > 0
          ? [
              {
                environmentId,
                environmentLabel: group.environmentLabel,
                paths: normalPaths,
                force: false,
              },
            ]
          : []),
        ...(forcedPaths.length > 0
          ? [
              {
                environmentId,
                environmentLabel: group.environmentLabel,
                paths: forcedPaths,
                force: true,
              },
            ]
          : []),
      ];
    });

    const results = await Promise.all(
      batches.map(async (batch) => ({
        environmentId: batch.environmentId,
        environmentLabel: batch.environmentLabel,
        result: await removeWorktrees({
          environmentId: batch.environmentId,
          input: {
            paths: batch.paths,
            force: batch.force,
            deleteMergedBranches,
          },
        }),
      })),
    );

    setRemovingScopeKey((current) => (current === requestScopeKey ? null : current));

    const removedKeys = new Set<string>();
    let removedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    let bytesFreed = 0;
    let branchesDeletedCount = 0;
    let firstFailedReason: string | undefined;
    let firstSkippedReason: string | undefined;

    for (const { environmentId, environmentLabel, result } of results) {
      if (result._tag === "Success") {
        removedCount += result.value.removedCount;
        skippedCount += result.value.skippedCount;
        failedCount += result.value.failedCount;
        bytesFreed += result.value.bytesFreed;
        for (const entry of result.value.entries) {
          if (entry.outcome === "removed") {
            removedKeys.add(worktreeItemKey(environmentId, entry.path));
            if (entry.branchDeleted !== null) {
              branchesDeletedCount += 1;
            }
          } else if (entry.outcome === "failed" && firstFailedReason === undefined) {
            firstFailedReason = entry.reason;
          } else if (entry.outcome === "skipped" && firstSkippedReason === undefined) {
            firstSkippedReason = entry.reason;
          }
        }
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not remove worktrees on ${{ environment: environmentLabel }}`,
          description: commandFailureDescription(result, messages, gt`An error occurred.`),
        });
      }
    }

    if (removedKeys.size > 0) {
      setScanSnapshot((current) => {
        if (!current || current.scopeKey !== requestScopeKey) return current;
        return {
          ...current,
          items: current.items.filter((entry) => !removedKeys.has(entry.key)),
        };
      });
      setSelection((current) => {
        if (current.scopeKey !== requestScopeKey) return current;
        const next = new Set(current.keys);
        for (const key of removedKeys) {
          next.delete(key);
        }
        return { scopeKey: requestScopeKey, keys: next };
      });
    }

    if (removedCount > 0) {
      toastManager.add({
        type: "success",
        title: gt`${plural(
          { count: removedCount },
          {
            one: part`Removed ${{ count: removedCount }} worktree`,
            other: part`Removed ${{ count: removedCount }} worktrees`,
          },
        )}`,
        description:
          branchesDeletedCount > 0
            ? gt`${plural(
                { count: branchesDeletedCount },
                {
                  one: part`${{ bytes: formatBytes(bytesFreed) }} recovered, ${{ count: branchesDeletedCount }} merged branch deleted.`,
                  other: part`${{ bytes: formatBytes(bytesFreed) }} recovered, ${{ count: branchesDeletedCount }} merged branches deleted.`,
                },
              )}`
            : gt`${{ bytes: formatBytes(bytesFreed) }} recovered.`,
      });
    }

    if (failedCount > 0) {
      toastManager.add({
        type: "error",
        title: gt`${plural(
          { count: failedCount },
          {
            one: part`${{ count: failedCount }} worktree could not be removed`,
            other: part`${{ count: failedCount }} worktrees could not be removed`,
          },
        )}`,
        ...(firstFailedReason ? { description: firstFailedReason } : {}),
      });
    }

    if (skippedCount > 0) {
      toastManager.add({
        type: "warning",
        title: gt`${plural(
          { count: skippedCount },
          {
            one: part`${{ count: skippedCount }} worktree was skipped`,
            other: part`${{ count: skippedCount }} worktrees were skipped`,
          },
        )}`,
        ...(firstSkippedReason ? { description: firstSkippedReason } : {}),
      });
    }
  };

  const mainRowProps = searchable
    ? setting("storage-worktree-disk-cleaner")
    : { title: gt`Worktree disk cleaner` };

  return (
    <SettingsSection
      id={searchable ? "storage-worktree-disk-cleaner-section" : undefined}
      title={gt`Worktree disk cleaner`}
      variant="plain"
    >
      <SettingsGroup>
        <SettingsRow
          {...mainRowProps}
          description={gt`Scan linked worktrees and leftover folders to measure disk usage and remove ones you no longer need.`}
          status={!anyCanScan ? gt`This connection lacks permission to scan worktrees.` : undefined}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={isScanning || isRemoving || !anyCanScan}
              onClick={() => void handleScan()}
            >
              {isScanning ? gt`Scanning…` : activeScan ? gt`Rescan` : gt`Scan worktrees`}
            </Button>
          }
        />
      </SettingsGroup>

      {activeScan ? (
        <SettingsGroup>
          {scannedItems.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
              <T>No linked worktrees or leftover folders found.</T>
            </p>
          ) : (
            <>
              <div className="space-y-3 px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <p className="text-xs font-medium text-muted-foreground tabular-nums">
                    {gt`${plural(
                      { count: scannedItems.length },
                      {
                        one: part`${{ count: scannedItems.length }} worktree, ${{ total: formatBytes(totalBytes) }} total, ${{ reclaimable: formatBytes(reclaimableBytes) }} reclaimable`,
                        other: part`${{ count: scannedItems.length }} worktrees, ${{ total: formatBytes(totalBytes) }} total, ${{ reclaimable: formatBytes(reclaimableBytes) }} reclaimable`,
                      },
                    )}`}
                  </p>
                  <div className="flex items-center gap-2">
                    <Switch
                      id={deleteBranchesId}
                      size="sm"
                      checked={deleteMergedBranches}
                      disabled={isRemoving || isScanning || !anyCanRemove}
                      onCheckedChange={(checked) =>
                        setDeleteBranchesState({ scopeKey, enabled: checked === true })
                      }
                    />
                    <label
                      htmlFor={deleteBranchesId}
                      className={cn(
                        "text-xs text-muted-foreground select-none",
                        isRemoving || isScanning || !anyCanRemove ? "opacity-64" : "cursor-pointer",
                      )}
                    >
                      <T>Delete merged local branches</T>
                    </label>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isRemoving || isScanning || selectableSafeKeys.length === 0}
                      onClick={() => setSelection({ scopeKey, keys: new Set(selectableSafeKeys) })}
                    >
                      <T>Select safe</T>
                    </Button>
                    {selectedItems.length > 0 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isRemoving || isScanning}
                        onClick={() => setSelection({ scopeKey, keys: EMPTY_SELECTED_KEYS })}
                      >
                        {gt({ context: "verb, clears selected worktrees" })`Clear`}
                      </Button>
                    ) : null}
                  </div>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={selectedItems.length === 0 || isRemoving || isScanning}
                    onClick={() => setConfirmScopeKey(scopeKey)}
                  >
                    {isRemoving
                      ? gt`Removing…`
                      : selectedItems.length === 0
                        ? gt`Remove selected`
                        : selectedHasKnownBytes
                          ? gt`Remove selected (${{ count: selectedItems.length }}, ${{ size: formatBytes(selectedKnownBytes) }})`
                          : gt`Remove selected (${{ count: selectedItems.length }})`}
                  </Button>
                </div>
              </div>
              {scannedItems.map((entry) => {
                const disabled =
                  entry.item.status === "active" ||
                  canRemoveByEnvironment.get(entry.environmentId) !== true ||
                  isRemoving ||
                  isScanning;
                return (
                  <WorktreeDiskItemRow
                    key={entry.key}
                    entry={entry}
                    checked={!disabled && selectedKeys.has(entry.key)}
                    disabled={disabled}
                    showEnvironmentLabel={showEnvironmentLabel}
                    onToggle={(checked) => toggleItemSelection(entry.key, checked)}
                  />
                );
              })}
            </>
          )}
        </SettingsGroup>
      ) : null}

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!isRemoving) setConfirmScopeKey(open ? scopeKey : null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`${plural(
                { count: selectedItems.length },
                {
                  one: part`Remove ${{ count: selectedItems.length }} worktree?`,
                  other: part`Remove ${{ count: selectedItems.length }} worktrees?`,
                },
              )}`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selectedHasKnownBytes
                ? gt`${plural(
                    { count: selectedItems.length },
                    {
                      one: part`This removes ${{ count: selectedItems.length }} selected worktree and frees about ${{ size: formatBytes(selectedKnownBytes) }}.`,
                      other: part`This removes ${{ count: selectedItems.length }} selected worktrees and frees about ${{ size: formatBytes(selectedKnownBytes) }}.`,
                    },
                  )}`
                : gt`${plural(
                    { count: selectedItems.length },
                    {
                      one: part`This removes ${{ count: selectedItems.length }} selected worktree.`,
                      other: part`This removes ${{ count: selectedItems.length }} selected worktrees.`,
                    },
                  )}`}
            </AlertDialogDescription>
            {dirtySelectedCount > 0 ? (
              <p className="rounded-lg border border-warning/30 bg-warning/8 px-3 py-2 text-sm text-warning-foreground">
                {gt`${plural(
                  { count: dirtySelectedCount },
                  {
                    one: part`${{ count: dirtySelectedCount }} selected worktree has uncommitted changes that will be permanently discarded.`,
                    other: part`${{ count: dirtySelectedCount }} selected worktrees have uncommitted changes that will be permanently discarded.`,
                  },
                )}`}
              </p>
            ) : null}
            {deleteMergedBranches && mergedSelectedCount > 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Merged local branches will be safely deleted with <code>git branch -d</code>.
                </T>
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={isRemoving} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={isRemoving || selectedItems.length === 0}
              onClick={() => void handleRemove()}
            >
              {isRemoving ? gt`Removing…` : gt`Remove`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
