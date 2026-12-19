const COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX = 620;
const COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX = 780;
const RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT = 3;

export function getRestingComposerImagePreviewCounts(imageCount: number): {
  visibleCount: number;
  overflowCount: number;
} {
  const visibleCount = Math.min(imageCount, RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT);
  return {
    visibleCount,
    overflowCount: Math.max(0, imageCount - visibleCount),
  };
}

export function shouldUseCompactComposerFooter(
  width: number | null,
  options?: { hasWideActions?: boolean },
): boolean {
  const breakpoint = options?.hasWideActions
    ? COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX
    : COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX;
  return width !== null && width < breakpoint;
}

export function shouldAnimateComposerRestingTransition(input: {
  hasCompletedInitialLayout: boolean;
  stateChanged: boolean;
  hasInterruptedAnimation: boolean;
}): boolean {
  return input.hasCompletedInitialLayout && (input.stateChanged || input.hasInterruptedAnimation);
}

export function shouldUseCompactComposerPrimaryActions(
  width: number | null,
  options?: { hasWideActions?: boolean },
): boolean {
  if (!options?.hasWideActions) {
    return false;
  }
  return width !== null && width < COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX;
}

export type ComposerQuotaDisplayMode = "full" | "compact" | "hidden";

export interface RestingComposerControlsMeasurement {
  gap: number;
  naturalFixedWidth: number;
  minimumFixedWidth: number;
  /** Fixed width when the model picker label is truncated to a minimum readable span. */
  readableFixedWidth?: number;
  /** Horizontal width saved by switching the effort suffix from full text to compact form. */
  compactEffortDelta?: number;
  /** Leading quota chip widths (full description vs compact percent), excluding flex gap. */
  quotaWidths?: {
    readonly full: number;
    readonly compact: number;
  };
  blockWidths: readonly number[];
  overflowWidth: number;
  iconOnlyBlockWidths?: readonly number[];
}

export interface RestingComposerControlsLayout {
  hiddenCount: number;
  iconOnlyCount?: number;
  quotaMode?: ComposerQuotaDisplayMode;
  compactEffort?: boolean;
  visible: boolean;
}

interface RestingControlsCandidate {
  readonly hiddenCount: number;
  readonly iconOnlyCount: number;
  readonly quotaMode: ComposerQuotaDisplayMode;
  readonly compactEffort: boolean;
  readonly width: number;
}

function restingComposerControlsWidth(
  input: RestingComposerControlsMeasurement,
  hiddenCount: number,
  fixedWidth = input.naturalFixedWidth,
  iconOnlyCount = 0,
): number {
  const { blockWidths, gap } = input;
  const visibleCount = blockWidths.length - hiddenCount;
  return (
    fixedWidth +
    blockWidths
      .slice(0, visibleCount)
      .reduce(
        (sum, width, index) =>
          sum +
          (index >= blockWidths.length - iconOnlyCount
            ? (input.iconOnlyBlockWidths?.[index] ?? width)
            : width),
        0,
      ) +
    (hiddenCount > 0 ? input.overflowWidth : 0) +
    gap * (visibleCount + (hiddenCount > 0 ? 1 : 0))
  );
}

const RESTING_CONTROLS_SLACK_PX = 1;

export function resolveRestingComposerControlsLayout(
  input: RestingComposerControlsMeasurement & {
    hostWidth: number;
    previous?: RestingComposerControlsLayout;
  },
): RestingComposerControlsLayout {
  const { blockWidths, hostWidth, previous } = input;
  const blockCount = blockWidths.length;
  const iconSteps = input.iconOnlyBlockWidths ? blockCount : 0;
  const hasQuota = input.quotaWidths !== undefined;
  const compactEffortDelta = Math.max(0, input.compactEffortDelta ?? 0);
  const hasCompactEffort = compactEffortDelta > 0;
  const readableFixedWidth = Math.min(
    input.naturalFixedWidth,
    Math.max(input.minimumFixedWidth, input.readableFixedWidth ?? input.naturalFixedWidth),
  );
  const quotaContribution = (quotaMode: ComposerQuotaDisplayMode) => {
    if (!input.quotaWidths || quotaMode === "hidden") return 0;
    const width = quotaMode === "full" ? input.quotaWidths.full : input.quotaWidths.compact;
    return width > 0 ? width + input.gap : 0;
  };
  const totalWidth = (
    quotaMode: ComposerQuotaDisplayMode,
    hiddenCount: number,
    iconOnlyCount: number,
    fixedWidth: number,
  ) =>
    quotaContribution(quotaMode) +
    restingComposerControlsWidth(input, hiddenCount, fixedWidth, iconOnlyCount);

  const candidates: RestingControlsCandidate[] = [];
  if (hasQuota) {
    candidates.push({
      hiddenCount: 0,
      iconOnlyCount: 0,
      quotaMode: "full",
      compactEffort: false,
      width: totalWidth("full", 0, 0, input.naturalFixedWidth),
    });
  }
  const blockQuotaMode: ComposerQuotaDisplayMode = hasQuota ? "compact" : "hidden";
  for (let blockStep = 0; blockStep <= iconSteps + blockCount; blockStep += 1) {
    const hiddenCount = Math.max(0, blockStep - iconSteps);
    const iconOnlyCount = Math.min(blockStep, iconSteps);
    const fixedWidth =
      blockStep === iconSteps + blockCount ? readableFixedWidth : input.naturalFixedWidth;
    candidates.push({
      hiddenCount,
      iconOnlyCount,
      quotaMode: blockQuotaMode,
      compactEffort: false,
      width: totalWidth(blockQuotaMode, hiddenCount, iconOnlyCount, fixedWidth),
    });
  }
  if (hasQuota) {
    candidates.push({
      hiddenCount: blockCount,
      iconOnlyCount: iconSteps,
      quotaMode: "hidden",
      compactEffort: false,
      width: totalWidth("hidden", blockCount, iconSteps, readableFixedWidth),
    });
  }
  if (hasCompactEffort) {
    candidates.push({
      hiddenCount: blockCount,
      iconOnlyCount: iconSteps,
      quotaMode: "hidden",
      compactEffort: true,
      width: totalWidth(
        "hidden",
        blockCount,
        iconSteps,
        Math.max(input.minimumFixedWidth, readableFixedWidth - compactEffortDelta),
      ),
    });
  }

  const previousIndex = previous
    ? candidates.findIndex(
        (candidate) =>
          candidate.hiddenCount === previous.hiddenCount &&
          candidate.iconOnlyCount === (previous.iconOnlyCount ?? 0) &&
          (!hasQuota || candidate.quotaMode === (previous.quotaMode ?? "full")) &&
          (!hasCompactEffort || candidate.compactEffort === (previous.compactEffort ?? false)),
      )
    : -1;

  let index = 0;
  // Use 1px slack for natural-width jitter on promotion; demote immediately to avoid clipping or layout
  // flapping.
  while (
    index < candidates.length - 1 &&
    candidates[index]!.width > hostWidth - (index < previousIndex ? RESTING_CONTROLS_SLACK_PX : 0)
  ) {
    index += 1;
  }
  const chosen = candidates[index]!;
  const minimumWidth = totalWidth(
    chosen.quotaMode,
    chosen.hiddenCount,
    chosen.iconOnlyCount,
    input.minimumFixedWidth,
  );
  const visible =
    previous && !previous.visible
      ? minimumWidth <= hostWidth - RESTING_CONTROLS_SLACK_PX
      : minimumWidth <= hostWidth;
  return {
    hiddenCount: chosen.hiddenCount,
    ...(input.iconOnlyBlockWidths ? { iconOnlyCount: chosen.iconOnlyCount } : {}),
    ...(hasQuota ? { quotaMode: chosen.quotaMode } : {}),
    ...(hasCompactEffort ? { compactEffort: chosen.compactEffort } : {}),
    visible,
  };
}

export function resolveScrollToEndClearance(input: {
  overlayHeight: number;
  mainSurfaceTop: number;
  button: { left: number; right: number };
  attachments: ReadonlyArray<{ top: number; left: number; right: number }>;
}): number {
  let contentTop = input.mainSurfaceTop;
  let top = contentTop;
  for (const attachment of input.attachments) {
    contentTop = Math.min(contentTop, attachment.top);
    if (attachment.left < input.button.right && attachment.right > input.button.left) {
      top = Math.min(top, attachment.top);
    }
  }
  return Math.ceil(input.overlayHeight - (top - contentTop));
}
