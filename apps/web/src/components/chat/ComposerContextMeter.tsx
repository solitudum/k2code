import { useGT, useLocale, useMessages } from "gt-react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

const RADIUS = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * How full the thread's context window is, as a ring beside the composer's attach button.
 * Hidden on narrow screens, where the footer controls already fill the row.
 */
export function ComposerContextMeter(props: {
  readonly usedTokens: number;
  readonly maxTokens: number;
  readonly usedPercentage: number;
  readonly autoCompactThreshold: number | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const used = Math.round(Math.max(0, Math.min(100, props.usedPercentage)));
  const label = gt`Context: ${{ used }}% used`;
  return (
    <SharedTooltipTrigger
      render={
        <div
          role="meter"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          className="hidden size-6 shrink-0 items-center justify-center rounded-(--control-radius) outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:flex"
        />
      }
      label={
        <span className="flex flex-col">
          <span className="text-foreground">{label}</span>
          <span className="text-muted-foreground">
            {gt`${{ used: props.usedTokens.toLocaleString(locale) }} of ${{ max: props.maxTokens.toLocaleString(locale) }} tokens`}
          </span>
          {props.autoCompactThreshold !== null ? (
            <span className="text-muted-foreground">
              {formatContextWindowCompactionMessage(props.autoCompactThreshold, m)}
            </span>
          ) : null}
        </span>
      }
    >
      {/* Same box and 1px drop as the attach icon beside it, so the two sit on one line. */}
      <svg viewBox="0 0 16 16" className="size-3.5 translate-y-px -rotate-90" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          fill="none"
          strokeWidth="2"
          className="stroke-muted-foreground/40"
        />
        {used > 0 ? (
          <circle
            cx="8"
            cy="8"
            r={RADIUS}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - used / 100)}
            className={
              used >= 90 ? "stroke-error" : used >= 80 ? "stroke-warning" : "stroke-primary"
            }
          />
        ) : null}
      </svg>
    </SharedTooltipTrigger>
  );
}
