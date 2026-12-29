import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorktreeDiskItem, WorktreeDiskItemStatus } from "@t3tools/contracts/settings";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as Atom from "effect/reactivity/Atom";
import { msg, part, plural, type Msg } from "gt-i18n";
import { useMemo, useRef, useState } from "react";
import { View } from "nitro-ui-renderer";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
} from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { Note, ToggleRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";
import type { ScopedMobileSettingsTarget } from "./scopedServerSettings.ts";

const BULK_REMOVE_KEY = "__safe__";

const WORKTREE_STATUS_LABELS: Record<WorktreeDiskItemStatus, string | Msg> = {
  active: msg({ context: "worktree status, currently in use" })`Active`,
  dirty: msg({ context: "worktree status, has uncommitted changes" })`Dirty`,
  merged: msg({ context: "worktree status, branch already merged" })`Merged`,
  orphaned: msg({ context: "worktree status, no thread uses it" })`Orphaned`,
  idle: msg({ context: "worktree status, clean and not active" })`Idle`,
};

interface ScannedWorktreeEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly item: WorktreeDiskItem;
}

interface ScanSnapshot {
  readonly items: readonly ScannedWorktreeEntry[];
  readonly totalBytes: number;
  readonly reclaimableBytes: number;
}

function summarizeEntries(items: readonly ScannedWorktreeEntry[]): ScanSnapshot {
  let totalBytes = 0;
  let reclaimableBytes = 0;
  for (const entry of items) {
    if (entry.item.bytes !== null) {
      totalBytes += entry.item.bytes;
      if (entry.item.safeToRemove) reclaimableBytes += entry.item.bytes;
    }
  }
  return { items, totalBytes, reclaimableBytes };
}

function sortEntries(items: readonly ScannedWorktreeEntry[]): ScannedWorktreeEntry[] {
  return [...items].sort((left, right) => {
    if (left.item.safeToRemove !== right.item.safeToRemove) {
      return left.item.safeToRemove ? -1 : 1;
    }
    const bytesDiff = (right.item.bytes ?? -1) - (left.item.bytes ?? -1);
    if (bytesDiff !== 0) return bytesDiff;
    const pathDiff = left.item.path.localeCompare(right.item.path);
    if (pathDiff !== 0) return pathDiff;
    return left.environmentId.localeCompare(right.environmentId);
  });
}

function worktreeTitle(item: WorktreeDiskItem): string {
  const branch = item.branch?.trim();
  return branch ? branch : item.name;
}

function worktreeStatusIcon(item: WorktreeDiskItem): string {
  switch (item.status) {
    case "active":
      return "bolt.circle";
    case "dirty":
      return "exclamationmark.triangle";
    case "merged":
      return "arrow.triangle.merge";
    case "orphaned":
      return "folder";
    case "idle":
      return item.isGitWorktree ? "arrow.triangle.branch" : "folder";
  }
}

function worktreeSubtitle(
  entry: ScannedWorktreeEntry,
  showEnvironmentLabel: boolean,
  m: MessageResolver,
): string {
  const { item } = entry;
  const title = worktreeTitle(item);
  const parts: string[] = [m(WORKTREE_STATUS_LABELS[item.status])];
  if (showEnvironmentLabel) parts.push(entry.environmentLabel);
  const projectTitle = item.projectTitle?.trim();
  if (projectTitle && projectTitle !== title) parts.push(projectTitle);
  const branch = item.branch?.trim();
  if (branch && branch !== title) parts.push(branch);
  const threadTitle = item.threadTitle?.trim();
  if (threadTitle && threadTitle !== title) parts.push(threadTitle);
  const reason = item.reason.trim();
  if (reason) parts.push(reason);
  return parts.join(", ");
}

function requiresForceRemoval(item: WorktreeDiskItem): boolean {
  return item.status === "dirty" || (!item.isGitWorktree && item.status !== "orphaned");
}

export function WorktreeDiskCleanerSection(props: {
  readonly targets: readonly ScopedMobileSettingsTarget<SettingsTarget>[];
  readonly projectSelected: boolean;
}) {
  const capableTargets = useMemo(
    () =>
      props.targets.filter(
        (target) =>
          target.environment.serverConfig.environment.capabilities.worktreeDiskScan === true,
      ),
    [props.targets],
  );
  if (capableTargets.length === 0) return null;

  const scopeKey = capableTargets
    .map(
      (target) =>
        `${target.environment.environmentId}:${props.projectSelected ? (target.projectId ?? "") : ""}`,
    )
    .join(",");

  return (
    <WorktreeDiskCleanerBody
      key={scopeKey}
      targets={capableTargets}
      projectSelected={props.projectSelected}
    />
  );
}

function WorktreeDiskCleanerBody(props: {
  readonly targets: readonly ScopedMobileSettingsTarget<SettingsTarget>[];
  readonly projectSelected: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();

  const capableEnvironmentIds = useMemo(() => {
    const ids: EnvironmentId[] = [];
    const seen = new Set<EnvironmentId>();
    for (const target of props.targets) {
      const id = target.environment.environmentId;
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }, [props.targets]);

  const permissionsAtom = useMemo(
    () =>
      Atom.make((get) => {
        const readable = new Set<EnvironmentId>();
        const writable = new Set<EnvironmentId>();
        for (const environmentId of capableEnvironmentIds) {
          const session = get(environmentSession.sessionStateAtom(environmentId));
          if (sessionHasScope(session, AuthOrchestrationReadScope)) readable.add(environmentId);
          if (sessionHasScope(session, AuthSettingsWriteScope)) writable.add(environmentId);
        }
        return { readable, writable };
      }),
    [capableEnvironmentIds],
  );
  const { readable: readableEnvironments, writable: writableEnvironments } =
    useAtomValue(permissionsAtom);

  const [scan, setScan] = useState<ScanSnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [deleteMergedBranches, setDeleteMergedBranches] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scanGeneration = useRef(0);

  const showEnvironmentLabel = capableEnvironmentIds.length > 1;
  const canScanAny = capableEnvironmentIds.some((id) => readableEnvironments.has(id));
  const busy = scanning || removingKey !== null;

  const safeWritableItems = scan
    ? scan.items.filter(
        (entry) => entry.item.safeToRemove && writableEnvironments.has(entry.environmentId),
      )
    : [];
  const safeKnownBytes = safeWritableItems.reduce(
    (total, entry) => total + (entry.item.bytes ?? 0),
    0,
  );
  const hasKnownSafeBytes = safeWritableItems.some((entry) => entry.item.bytes !== null);
  const showDeleteMergedToggle =
    scan !== null &&
    scan.items.some(
      (entry) => entry.item.branchMerged && writableEnvironments.has(entry.environmentId),
    );

  const handleScan = async () => {
    if (busy) return;
    const requests: Array<{
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly projectId: ProjectId | null;
    }> = [];
    const seenRequests = new Set<string>();
    for (const target of props.targets) {
      const environmentId = target.environment.environmentId;
      if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) continue;
      const projectId = props.projectSelected ? target.projectId : null;
      const requestKey = `${environmentId}:${projectId ?? ""}`;
      if (seenRequests.has(requestKey)) continue;
      seenRequests.add(requestKey);
      requests.push({
        environmentId,
        environmentLabel: target.environment.label,
        projectId,
      });
    }
    if (requests.length === 0) {
      setError(mNow(msg("This connection does not have permission to scan worktrees.")));
      return;
    }

    const generation = ++scanGeneration.current;
    setScanning(true);
    setFeedback(null);
    setError(null);

    const results = await Promise.all(
      requests.map(async (request) => ({
        request,
        result: await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.scanWorktrees,
          {
            environmentId: request.environmentId,
            input: request.projectId !== null ? { projectId: request.projectId } : {},
          },
          { reportFailure: false },
        ),
      })),
    );

    if (scanGeneration.current !== generation) return;
    setScanning(false);

    const deduped = new Map<string, ScannedWorktreeEntry>();
    const scanErrors: string[] = [];
    let succeeded = 0;

    for (const { request, result } of results) {
      if (result._tag === "Success") {
        succeeded += 1;
        for (const item of result.value.items) {
          const entryKey = `${request.environmentId}\0${item.path}`;
          if (!deduped.has(entryKey)) {
            deduped.set(entryKey, {
              key: entryKey,
              environmentId: request.environmentId,
              environmentLabel: request.environmentLabel,
              item,
            });
          }
        }
      } else {
        const message =
          errorDisplayMessage(squashAtomCommandFailure(result), mNow) ??
          mNow(msg("Could not scan worktrees."));
        scanErrors.push(
          showEnvironmentLabel
            ? mNow(msg`${{ environment: request.environmentLabel }}: ${{ message }}`)
            : message,
        );
      }
    }

    if (succeeded > 0) {
      setScan(summarizeEntries(sortEntries([...deduped.values()])));
    }
    if (scanErrors.length > 0) {
      setError(scanErrors[0] ?? mNow(msg("Could not scan worktrees.")));
    }
  };

  const removeEntries = async (
    entries: readonly ScannedWorktreeEntry[],
    force: boolean,
    activeKey: string,
  ) => {
    if (busy || entries.length === 0) return;

    const grouped = new Map<EnvironmentId, { readonly label: string; readonly paths: string[] }>();
    for (const entry of entries) {
      if (!readEnvironmentScope(entry.environmentId, AuthSettingsWriteScope)) continue;
      const existing = grouped.get(entry.environmentId);
      if (existing) {
        existing.paths.push(entry.item.path);
      } else {
        grouped.set(entry.environmentId, {
          label: entry.environmentLabel,
          paths: [entry.item.path],
        });
      }
    }
    if (grouped.size === 0) {
      setError(mNow(msg("This connection does not have permission to remove worktrees.")));
      return;
    }

    setRemovingKey(activeKey);
    setFeedback(null);
    setError(null);

    const results = await Promise.all(
      [...grouped.entries()].map(async ([environmentId, group]) => ({
        environmentId,
        environmentLabel: group.label,
        result: await runAtomCommand(
          appAtomRegistry,
          serverEnvironment.removeWorktrees,
          {
            environmentId,
            input: {
              paths: group.paths,
              force,
              deleteMergedBranches,
            },
          },
          { reportFailure: false },
        ),
      })),
    );

    setRemovingKey(null);

    const removedKeys = new Set<string>();
    const issueReasons: string[] = [];
    let removedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    let bytesFreed = 0;
    let deletedBranches = 0;

    for (const { environmentId, environmentLabel, result } of results) {
      if (result._tag === "Success") {
        removedCount += result.value.removedCount;
        skippedCount += result.value.skippedCount;
        failedCount += result.value.failedCount;
        bytesFreed += result.value.bytesFreed;
        for (const entry of result.value.entries) {
          if (entry.outcome === "removed") {
            removedKeys.add(`${environmentId}\0${entry.path}`);
            if (entry.branchDeleted !== null) deletedBranches += 1;
          } else if (entry.reason.trim()) {
            const reason = entry.reason.trim();
            issueReasons.push(
              showEnvironmentLabel
                ? mNow(msg`${{ environment: environmentLabel }}: ${{ message: reason }}`)
                : reason,
            );
          }
        }
      } else {
        const message =
          errorDisplayMessage(squashAtomCommandFailure(result), mNow) ??
          mNow(msg("Could not remove worktrees."));
        issueReasons.push(
          showEnvironmentLabel
            ? mNow(msg`${{ environment: environmentLabel }}: ${{ message }}`)
            : message,
        );
      }
    }

    if (removedKeys.size > 0) {
      setScan((current) => {
        if (current === null) return null;
        return summarizeEntries(current.items.filter((entry) => !removedKeys.has(entry.key)));
      });
    }

    if (removedCount > 0) {
      if (bytesFreed > 0 && deletedBranches > 0) {
        setFeedback(
          mNow(
            msg`Removed ${plural({ removed: removedCount }, { one: part`${{ removed: removedCount }} worktree`, other: part`${{ removed: removedCount }} worktrees` })}, deleted ${plural({ branches: deletedBranches }, { one: part`${{ branches: deletedBranches }} merged branch`, other: part`${{ branches: deletedBranches }} merged branches` })}, and freed ${{ size: formatBytes(bytesFreed) }}.`,
          ),
        );
      } else if (bytesFreed > 0) {
        setFeedback(
          mNow(
            msg`Removed ${plural({ count: removedCount }, { one: part`${{ count: removedCount }} worktree`, other: part`${{ count: removedCount }} worktrees` })} and freed ${{ size: formatBytes(bytesFreed) }}.`,
          ),
        );
      } else if (deletedBranches > 0) {
        setFeedback(
          mNow(
            msg`Removed ${plural({ removed: removedCount }, { one: part`${{ removed: removedCount }} worktree`, other: part`${{ removed: removedCount }} worktrees` })} and deleted ${plural({ branches: deletedBranches }, { one: part`${{ branches: deletedBranches }} merged branch`, other: part`${{ branches: deletedBranches }} merged branches` })}.`,
          ),
        );
      } else {
        setFeedback(
          mNow(
            msg`Removed ${plural({ count: removedCount }, { one: part`${{ count: removedCount }} worktree`, other: part`${{ count: removedCount }} worktrees` })}.`,
          ),
        );
      }
    }

    const uniqueReasons = [...new Set(issueReasons)];
    const firstReason = uniqueReasons[0];
    if (firstReason !== undefined) {
      if (failedCount > 0 && skippedCount > 0) {
        setError(
          mNow(
            msg`${plural({ failed: failedCount }, { one: part`${{ failed: failedCount }} removal failed`, other: part`${{ failed: failedCount }} removals failed` })}, ${plural({ skipped: skippedCount }, { one: part`${{ skipped: skippedCount }} skipped`, other: part`${{ skipped: skippedCount }} skipped` })}: ${{ reason: firstReason }}`,
          ),
        );
      } else if (failedCount > 0) {
        setError(
          mNow(
            msg`${plural({ count: failedCount }, { one: part`${{ count: failedCount }} removal failed`, other: part`${{ count: failedCount }} removals failed` })}: ${{ reason: firstReason }}`,
          ),
        );
      } else if (skippedCount > 0) {
        setError(
          mNow(
            msg`${plural({ count: skippedCount }, { one: part`${{ count: skippedCount }} worktree skipped`, other: part`${{ count: skippedCount }} worktrees skipped` })}: ${{ reason: firstReason }}`,
          ),
        );
      } else {
        setError(firstReason);
      }
    } else if (removedCount === 0) {
      setError(mNow(msg("No worktrees were removed.")));
    }
  };

  const confirmRemoveSafe = async () => {
    if (busy || safeWritableItems.length === 0) return;
    const count = safeWritableItems.length;
    const size = formatBytes(safeKnownBytes);
    const message = deleteMergedBranches
      ? hasKnownSafeBytes
        ? m(
            msg`This removes ${plural({ count }, { one: part`${{ count }} safe worktree`, other: part`${{ count }} safe worktrees` })} (about ${{ size }}) and deletes their merged local branches. Active and dirty worktrees are not affected.`,
          )
        : m(
            msg`This removes ${plural({ count }, { one: part`${{ count }} safe worktree`, other: part`${{ count }} safe worktrees` })} and deletes their merged local branches. Active and dirty worktrees are not affected.`,
          )
      : hasKnownSafeBytes
        ? m(
            msg`This removes ${plural({ count }, { one: part`${{ count }} safe worktree`, other: part`${{ count }} safe worktrees` })} (about ${{ size }}). Active and dirty worktrees are not affected.`,
          )
        : m(
            msg`This removes ${plural({ count }, { one: part`${{ count }} safe worktree`, other: part`${{ count }} safe worktrees` })}. Active and dirty worktrees are not affected.`,
          );
    const confirmed = await confirm({
      title: m(msg("Remove safe worktrees?")),
      message,
      confirmText: m(msg({ context: "verb, removes worktrees" })`Remove`),
      destructive: true,
    });
    if (!confirmed) return;
    await removeEntries(safeWritableItems, false, BULK_REMOVE_KEY);
  };

  const confirmRemoveSingle = async (entry: ScannedWorktreeEntry) => {
    if (busy || entry.item.status === "active" || !writableEnvironments.has(entry.environmentId)) {
      return;
    }
    const { item } = entry;
    const name = worktreeTitle(item);
    const force = requiresForceRemoval(item);
    const size = item.bytes !== null ? formatBytes(item.bytes) : null;
    const message =
      item.status === "dirty"
        ? size !== null
          ? m(
              msg`This worktree (${{ size }}) has uncommitted changes. Removing it permanently discards all uncommitted changes and cannot be undone.`,
            )
          : m(
              msg(
                "This worktree has uncommitted changes. Removing it permanently discards all uncommitted changes and cannot be undone.",
              ),
            )
        : !item.isGitWorktree && item.status !== "orphaned"
          ? size !== null
            ? m(
                msg`This folder (${{ size }}) is still referenced by a thread. Removing it permanently deletes its files from disk.`,
              )
            : m(
                msg(
                  "This folder is still referenced by a thread. Removing it permanently deletes its files from disk.",
                ),
              )
          : deleteMergedBranches && item.branchMerged && item.branch !== null
            ? size !== null
              ? m(
                  msg`This removes the worktree (${{ size }}) from disk and deletes the merged local branch ${{ branch: item.branch }}.`,
                )
              : m(
                  msg`This removes the worktree from disk and deletes the merged local branch ${{ branch: item.branch }}.`,
                )
            : size !== null
              ? m(msg`This removes the worktree (${{ size }}) from disk.`)
              : m(msg("This removes the worktree from disk."));
    const confirmed = await confirm({
      title: m(msg`Remove ${{ name }}?`),
      message,
      confirmText:
        item.status === "dirty"
          ? m(msg("Discard & remove"))
          : m(msg({ context: "verb, removes a worktree" })`Remove`),
      destructive: true,
    });
    if (!confirmed) return;
    await removeEntries([entry], force, entry.key);
  };

  const sectionFooter =
    scan === null
      ? canScanAny
        ? m(msg("Inspect linked worktrees and leftover folders to reclaim disk space."))
        : m(msg("This connection does not have permission to scan worktrees."))
      : scan.items.length === 0
        ? m(msg("No linked worktrees or leftover folders found."))
        : scan.reclaimableBytes > 0
          ? m(
              msg`${plural({ count: scan.items.length }, { one: part`${{ count: scan.items.length }} worktree`, other: part`${{ count: scan.items.length }} worktrees` })} (${{ total: formatBytes(scan.totalBytes) }} total, ${{ reclaimable: formatBytes(scan.reclaimableBytes) }} reclaimable).`,
            )
          : m(
              msg`${plural({ count: scan.items.length }, { one: part`${{ count: scan.items.length }} worktree`, other: part`${{ count: scan.items.length }} worktrees` })} (${{ total: formatBytes(scan.totalBytes) }} total).`,
            );

  const safeDetail = hasKnownSafeBytes
    ? m(
        msg`${plural({ count: safeWritableItems.length }, { one: part`${{ count: safeWritableItems.length }} item`, other: part`${{ count: safeWritableItems.length }} items` })}, ${{ size: formatBytes(safeKnownBytes) }}`,
      )
    : m(
        msg`${plural({ count: safeWritableItems.length }, { one: part`${{ count: safeWritableItems.length }} item`, other: part`${{ count: safeWritableItems.length }} items` })}`,
      );

  return (
    <View layout={{ gap: 8 }}>
      <GroupedSection title={m(msg("Worktree disk cleaner"))} footer={sectionFooter}>
        <GroupedRow
          icon={scan !== null ? "arrow.clockwise" : "magnifyingglass"}
          title={
            scanning
              ? m(msg("Scanning…"))
              : scan !== null
                ? m(msg("Rescan worktrees"))
                : m(msg("Scan worktrees"))
          }
          {...(scan !== null && scan.items.length > 0
            ? { detail: formatBytes(scan.totalBytes) }
            : {})}
          {...(scanning ? { accessory: <ActivityIndicator /> } : {})}
          disabled={!canScanAny || busy}
          onPress={() => void handleScan()}
        />
        {showDeleteMergedToggle ? (
          <ToggleRow
            title={m(msg("Delete merged local branches"))}
            description={m(
              msg("Also delete local git branches already merged into the default branch."),
            )}
            value={deleteMergedBranches}
            disabled={busy}
            onChange={setDeleteMergedBranches}
          />
        ) : null}
        {safeWritableItems.length > 0 ? (
          <GroupedRow
            icon="trash"
            iconColor={theme.danger}
            tint={theme.danger}
            title={m(msg("Remove safe worktrees"))}
            detail={safeDetail}
            {...(removingKey === BULK_REMOVE_KEY ? { accessory: <ActivityIndicator /> } : {})}
            disabled={busy}
            onPress={() => void confirmRemoveSafe()}
          />
        ) : null}
        {scan?.items.map((entry) => {
          const canRemove =
            entry.item.status !== "active" && writableEnvironments.has(entry.environmentId);
          return (
            <GroupedRow
              key={entry.key}
              icon={worktreeStatusIcon(entry.item)}
              title={worktreeTitle(entry.item)}
              subtitle={worktreeSubtitle(entry, showEnvironmentLabel, m)}
              detail={
                entry.item.bytes !== null ? formatBytes(entry.item.bytes) : m(msg("Unknown size"))
              }
              {...(removingKey === entry.key ? { accessory: <ActivityIndicator /> } : {})}
              disabled={!canRemove || busy}
              {...(canRemove ? { onPress: () => void confirmRemoveSingle(entry) } : {})}
            />
          );
        })}
      </GroupedSection>
      {feedback === null ? null : <Note>{feedback}</Note>}
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </View>
  );
}
