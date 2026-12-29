import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { T } from "gt-react";
import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "lucide-react";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { MiddleTruncate } from "./ui/middle-truncate";

export type ThreadCommandSubtitleVariant =
  | "favicon-workspace-harness"
  | "favicon-workspace"
  | "favicon-branch-harness";

const THREAD_COMMAND_SUBTITLE_VARIANT: ThreadCommandSubtitleVariant = "favicon-workspace-harness";

export const COMMAND_PALETTE_META_ICON_CLASS = "size-3 shrink-0 text-muted-foreground/70";

function WorkspaceIcon(props: { variant: ThreadCommandSubtitleVariant; isWorktree: boolean }) {
  if (props.isWorktree) {
    return <FolderGit2Icon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
  }
  if (props.variant === "favicon-branch-harness") {
    return <GitBranchIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
  }
  return <FolderIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
}

export function ThreadCommandSubtitle(props: {
  project: ProjectFaviconProject | null;
  projectIconFallbacks: ReadonlyArray<ProjectFaviconProject>;
  projectTitle: string | null;
  environmentLabel?: string | null;
  branch: string | null;
  worktreePath: string | null;
  isCurrent: boolean;
  driverKind?: ProviderDriverKind | null;
  providerDisplayName?: string | null;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  variant?: ThreadCommandSubtitleVariant;
  className?: string;
}) {
  const variant = props.variant ?? THREAD_COMMAND_SUBTITLE_VARIANT;
  const isWorktree = props.worktreePath != null && props.worktreePath.trim().length > 0;
  const showHarness =
    variant !== "favicon-workspace" && props.driverKind != null && props.providerDisplayName;

  const projectLabel = props.projectTitle?.trim() || null;
  const environmentLabel = props.environmentLabel?.trim() || null;
  const branchLabel = props.branch?.trim() || null;

  if (!projectLabel && !environmentLabel && !branchLabel && !props.isCurrent && !showHarness) {
    return null;
  }

  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-2 text-xs text-muted-foreground/70",
        props.className,
      )}
    >
      {projectLabel ? (
        <span className="inline-flex max-w-max min-w-0 flex-1 items-center gap-1">
          {props.project ? (
            <ProjectFavicon
              project={props.project}
              fallbackProjects={props.projectIconFallbacks}
              className="size-3 shrink-0"
            />
          ) : null}
          <span className="truncate" dir={textDirection(projectLabel)}>
            {projectLabel}
          </span>
        </span>
      ) : null}
      {environmentLabel ? (
        <span className="max-w-max flex-1 truncate" dir={textDirection(environmentLabel)}>
          {environmentLabel}
        </span>
      ) : null}

      {branchLabel ? (
        <span className="inline-flex max-w-max min-w-0 flex-1 items-center gap-1">
          <WorkspaceIcon variant={variant} isWorktree={isWorktree} />
          <MiddleTruncate value={branchLabel} className="min-w-0 flex-1" />
        </span>
      ) : null}

      {showHarness && props.driverKind ? (
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.providerDisplayName ?? props.driverKind}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.acpRegistryIconUrl}
          iconClassName="size-3 shrink-0 opacity-70"
        />
      ) : null}

      {props.isCurrent ? (
        <span className="max-w-max flex-1 truncate">
          <T>Current thread</T>
        </span>
      ) : null}
    </span>
  );
}
