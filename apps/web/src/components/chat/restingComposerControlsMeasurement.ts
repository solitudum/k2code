import type { RestingComposerControlsMeasurement } from "../composerFooterLayout";

const MIN_READABLE_MODEL_LABEL_PX = 48;

function elementOuterWidth(element: Element): number {
  const width = element.getBoundingClientRect().width;
  if (width === 0) return 0;
  const style = getComputedStyle(element);
  return (
    width +
    (Number.parseFloat(style.marginInlineStart) || 0) +
    (Number.parseFloat(style.marginInlineEnd) || 0)
  );
}

function elementInlineMarginWidth(element: Element): number {
  const style = getComputedStyle(element);
  return (
    (Number.parseFloat(style.marginInlineStart) || 0) +
    (Number.parseFloat(style.marginInlineEnd) || 0)
  );
}

function flexChildren(container: Element): Element[] {
  const items: Element[] = [];
  for (const child of Array.from(container.children)) {
    if (getComputedStyle(child).display === "contents") {
      items.push(...flexChildren(child));
    } else {
      items.push(child);
    }
  }
  return items;
}

function measureEffortSuffixWidths(
  suffix: HTMLElement,
  innerGap: number,
): { full: number; compact: number } {
  const suffixStyle = getComputedStyle(suffix);
  const suffixGap = Number.parseFloat(suffixStyle.columnGap) || 0;
  const suffixMargin = elementInlineMarginWidth(suffix);
  const fullWidths: number[] = [];
  const compactWidths: number[] = [];
  for (const child of Array.from(suffix.children)) {
    const width = elementOuterWidth(child);
    if (width === 0) continue;
    if (child.hasAttribute("data-composer-control-label")) {
      fullWidths.push(width);
    } else if (child.hasAttribute("data-composer-control-compact-icon")) {
      compactWidths.push(width);
    } else {
      fullWidths.push(width);
      compactWidths.push(width);
    }
  }
  const rowWidth = (widths: readonly number[]) =>
    widths.length === 0
      ? 0
      : widths.reduce((sum, width) => sum + width, 0) +
        suffixGap * (widths.length - 1) +
        innerGap +
        suffixMargin;
  return {
    full: rowWidth(fullWidths),
    compact: rowWidth(compactWidths),
  };
}

function measureProviderModelPickerWidths(picker: HTMLElement): {
  natural: number;
  readable: number;
  minimum: number;
  compactEffortDelta: number;
} {
  const renderedWidth = picker.getBoundingClientRect().width;
  const style = getComputedStyle(picker);
  const inlineMargin = elementInlineMarginWidth(picker);
  const minimum = (Number.parseFloat(style.minWidth) || 0) + inlineMargin;
  if (renderedWidth === 0) {
    return { natural: 0, readable: 0, minimum, compactEffortDelta: 0 };
  }
  const label = picker.querySelector<HTMLElement>('[data-chat-provider-model-picker-label="true"]');
  const labelIsCollapsed = label?.clientWidth === 0 && getComputedStyle(label).flexGrow === "0";
  // A label with its own max width, such as a long model name, never grows past it.
  const labelMaxWidth = label ? Number.parseFloat(getComputedStyle(label).maxWidth) : Number.NaN;
  const labelNaturalWidth =
    label && !labelIsCollapsed
      ? Math.min(
          label.scrollWidth,
          Number.isFinite(labelMaxWidth) ? labelMaxWidth : Number.POSITIVE_INFINITY,
        )
      : 0;
  const maxWidth = Number.parseFloat(style.maxWidth);
  const clampMax = (width: number) =>
    Math.min(width, Number.isFinite(maxWidth) ? maxWidth : Number.POSITIVE_INFINITY);

  const inner = picker.firstElementChild instanceof HTMLElement ? picker.firstElementChild : null;
  if (!inner) {
    const natural = clampMax(renderedWidth) + inlineMargin;
    return { natural, readable: natural, minimum, compactEffortDelta: 0 };
  }

  const innerGap = Number.parseFloat(getComputedStyle(inner).columnGap) || 0;
  const suffix = picker.querySelector<HTMLElement>("[data-composer-model-effort-suffix]");
  const items = flexChildren(inner);
  const nonSuffixItems = items.filter((item) => item !== suffix);
  const fixedOtherWidth = nonSuffixItems.reduce(
    (sum, item) => sum + (item === label ? 0 : elementOuterWidth(item)),
    0,
  );
  const chromeWidth =
    (Number.parseFloat(style.paddingInlineStart) || 0) +
    (Number.parseFloat(style.paddingInlineEnd) || 0) +
    (Number.parseFloat(style.borderInlineStartWidth) || 0) +
    (Number.parseFloat(style.borderInlineEndWidth) || 0) +
    innerGap * Math.max(0, nonSuffixItems.length - 1);
  const suffixWidths = suffix ? measureEffortSuffixWidths(suffix, innerGap) : null;
  const fullNonLabelWidth = chromeWidth + fixedOtherWidth + (suffixWidths?.full ?? 0);
  const natural = clampMax(fullNonLabelWidth + labelNaturalWidth) + inlineMargin;
  const readableLabelWidth = Math.min(labelNaturalWidth, MIN_READABLE_MODEL_LABEL_PX);
  const readable = Math.min(
    natural,
    clampMax(fullNonLabelWidth + readableLabelWidth) + inlineMargin,
  );
  const compactEffortDelta = suffixWidths
    ? Math.max(0, suffixWidths.full - suffixWidths.compact)
    : 0;
  return { natural, readable, minimum, compactEffortDelta };
}

function measureQuotaWidths(
  controls: HTMLElement,
): { readonly full: number; readonly compact: number } | undefined {
  const quota = controls.querySelector<HTMLElement>("[data-composer-quota]");
  if (!quota) return undefined;
  const button = quota.querySelector<HTMLElement>("button");
  const full = quota.querySelector<HTMLElement>("[data-composer-quota-full]");
  const compact = quota.querySelector<HTMLElement>("[data-composer-quota-compact]");
  if (!button || !full || !compact) return undefined;
  const buttonStyle = getComputedStyle(button);
  const icon = button.querySelector("[data-composer-control-icon]");
  const iconWidth = icon ? elementOuterWidth(icon) : 0;
  const buttonGap = Number.parseFloat(buttonStyle.columnGap) || 0;
  const chromeWidth =
    (Number.parseFloat(buttonStyle.paddingInlineStart) || 0) +
    (Number.parseFloat(buttonStyle.paddingInlineEnd) || 0) +
    (Number.parseFloat(buttonStyle.borderInlineStartWidth) || 0) +
    (Number.parseFloat(buttonStyle.borderInlineEndWidth) || 0) +
    iconWidth +
    (iconWidth > 0 ? buttonGap : 0) +
    elementInlineMarginWidth(button) +
    elementInlineMarginWidth(quota);
  return {
    full: chromeWidth + full.getBoundingClientRect().width,
    compact: chromeWidth + compact.getBoundingClientRect().width,
  };
}

function controlBlockWidths(block: HTMLElement): { natural: number; iconOnly: number } {
  const compact = block.dataset.composerBlockIconOnly === "true";
  let natural = elementOuterWidth(block);
  let iconOnly = natural;
  for (const label of block.querySelectorAll<HTMLElement>("[data-composer-control-label]")) {
    const labelStyle = getComputedStyle(label);
    const inFlow = labelStyle.position !== "absolute";
    // Phone sr-only clipping survives compact styles overriding the label width.
    if (!inFlow && (!compact || labelStyle.clip !== "auto")) continue;
    const labelWidth = label.scrollWidth;
    const renderedWidth = inFlow ? label.getBoundingClientRect().width : 0;
    const gap = Number.parseFloat(getComputedStyle(label.parentElement!).columnGap) || 0;
    natural += labelWidth - renderedWidth + (inFlow ? 0 : gap);
    iconOnly -= renderedWidth + (inFlow ? gap : 0);
  }
  for (const icon of block.querySelectorAll<HTMLElement>("[data-composer-control-compact-icon]")) {
    const width = elementOuterWidth(icon);
    const gap = Number.parseFloat(getComputedStyle(icon.parentElement!).columnGap) || 0;
    natural -= compact ? width + gap : 0;
    iconOnly += compact ? 0 : width + gap;
  }
  return { natural, iconOnly: Math.min(natural, iconOnly) };
}

/** Measure independently of controls hidden by the previous render. */
export function measureRestingComposerControls(
  controls: HTMLElement,
): RestingComposerControlsMeasurement | null {
  const gap = Number.parseFloat(getComputedStyle(controls).columnGap) || 0;
  const picker = controls.querySelector<HTMLElement>("[data-chat-provider-model-picker]");
  const leadingControl =
    picker ?? controls.querySelector<HTMLElement>('[data-chat-provider-unavailable="true"]');
  if (!leadingControl) return null;
  const separator = controls.querySelector<HTMLElement>("[data-resting-controls-separator]");
  const separatorWidth = separator ? elementOuterWidth(separator) : 0;
  const team = controls.querySelector<HTMLElement>("[data-thread-team-control]");
  const teamWidth = team ? elementOuterWidth(team) : 0;
  const overflow = controls.querySelector<HTMLElement>("[data-resting-controls-overflow]");
  const trailingFixedWidth =
    (separatorWidth > 0 ? separatorWidth + gap : 0) + (teamWidth > 0 ? teamWidth + gap : 0);
  const pickerWidths = picker ? measureProviderModelPickerWidths(picker) : null;
  const unavailableWidth = picker ? 0 : elementOuterWidth(leadingControl);
  const quotaWidths = measureQuotaWidths(controls);
  const blocks = Array.from(controls.querySelectorAll<HTMLElement>("[data-resting-block]"));
  const widths = blocks.map(controlBlockWidths);
  return {
    gap,
    naturalFixedWidth:
      (pickerWidths ? pickerWidths.natural : unavailableWidth) + trailingFixedWidth,
    readableFixedWidth:
      (pickerWidths ? pickerWidths.readable : unavailableWidth) + trailingFixedWidth,
    minimumFixedWidth:
      (pickerWidths ? pickerWidths.minimum : unavailableWidth) + trailingFixedWidth,
    ...(pickerWidths && pickerWidths.compactEffortDelta > 0
      ? { compactEffortDelta: pickerWidths.compactEffortDelta }
      : {}),
    ...(quotaWidths ? { quotaWidths } : {}),
    blockWidths: widths.map((width) => width.natural),
    iconOnlyBlockWidths: widths.map((width) => width.iconOnly),
    overflowWidth: overflow ? elementOuterWidth(overflow) : 0,
  };
}
