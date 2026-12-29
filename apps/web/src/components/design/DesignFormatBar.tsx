import type { DesignElementStyle, DesignStyleChange } from "@t3tools/contracts/design";
import { useGT } from "gt-react";
import {
  AArrowDownIcon,
  AArrowUpIcon,
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BaselineIcon,
  BoldIcon,
  ItalicIcon,
  PaintBucketIcon,
  UnderlineIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { hexToHsv, type HsvColor, hsvToHex } from "~/lib/color";
import { Button } from "../ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import {
  cssColorToHex,
  designFormatState,
  stepFontSize,
  type TextAlign,
  toggleBold,
  toggleItalic,
  toggleUnderline,
} from "./designFormat.logic";

const SWATCHES = [
  "#000000",
  "#ffffff",
  "#6b7280",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#14b8a6",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#ec4899",
];

type ApplyStyle = (changes: ReadonlyArray<DesignStyleChange>) => void;

/** Sets a few inline styles on the selected board element; the board's own CSS stays as written. */
export function DesignFormatBar(props: {
  readonly style: DesignElementStyle;
  readonly onChange: ApplyStyle;
}) {
  const gt = useGT();
  const { style } = props;
  const state = designFormatState(style);
  const set = (change: DesignStyleChange) => props.onChange([change]);
  const smaller = state.fontSize === null ? null : stepFontSize(state.fontSize, -1);
  const larger = state.fontSize === null ? null : stepFontSize(state.fontSize, 1);
  const alignments: ReadonlyArray<{ value: TextAlign; label: string; icon: ReactElement }> = [
    { value: "left", label: gt`Align left`, icon: <AlignLeftIcon /> },
    { value: "center", label: gt`Align center`, icon: <AlignCenterIcon /> },
    { value: "right", label: gt`Align right`, icon: <AlignRightIcon /> },
  ];
  return (
    <div
      className="flex flex-wrap items-center"
      role="toolbar"
      aria-label={gt({ context: "toolbar of text styles" })`Format`}
    >
      <FormatToggle
        label={gt({ context: "text style toggle" })`Bold`}
        pressed={state.bold}
        onToggle={() => set(toggleBold(state))}
        icon={<BoldIcon />}
      />
      <FormatToggle
        label={gt({ context: "text style toggle" })`Italic`}
        pressed={state.italic}
        onToggle={() => set(toggleItalic(state))}
        icon={<ItalicIcon />}
      />
      <FormatToggle
        label={gt({ context: "text style toggle" })`Underline`}
        pressed={state.underline}
        onToggle={() => set(toggleUnderline(style))}
        icon={<UnderlineIcon />}
      />
      <Separator orientation="vertical" className="mx-0.5 h-4" />
      {alignments.map((alignment) => (
        <FormatToggle
          key={alignment.value}
          label={alignment.label}
          pressed={state.align === alignment.value}
          onToggle={() => set({ property: "text-align", value: alignment.value })}
          icon={alignment.icon}
        />
      ))}
      <Separator orientation="vertical" className="mx-0.5 h-4" />
      <FormatButton
        label={gt`Smaller text`}
        disabled={smaller === null}
        onClick={() => {
          if (smaller !== null) set({ property: "font-size", value: `${smaller}px` });
        }}
      >
        <AArrowDownIcon />
      </FormatButton>
      <span className="w-6 text-center text-muted-foreground text-xs tabular-nums">
        {state.fontSize ?? "–"}
      </span>
      <FormatButton
        label={gt`Larger text`}
        disabled={larger === null}
        onClick={() => {
          if (larger !== null) set({ property: "font-size", value: `${larger}px` });
        }}
      >
        <AArrowUpIcon />
      </FormatButton>
      <Separator orientation="vertical" className="mx-0.5 h-4" />
      <ColorControl
        label={gt`Text color`}
        icon={<BaselineIcon />}
        value={cssColorToHex(style.color)}
        onChange={(value) => set({ property: "color", value })}
      />
      <ColorControl
        label={gt`Fill color`}
        icon={<PaintBucketIcon />}
        value={cssColorToHex(style.backgroundColor)}
        onChange={(value) => set({ property: "background-color", value })}
      />
    </div>
  );
}

function FormatToggle(props: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onToggle: () => void;
  readonly icon: ReactElement;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <Toggle
          size="xs"
          variant="ghost"
          aria-label={props.label}
          pressed={props.pressed}
          onPressedChange={props.onToggle}
        />
      }
    >
      {props.icon}
    </SharedTooltipTrigger>
  );
}

function FormatButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={props.onClick}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function ColorControl(props: {
  readonly label: string;
  readonly icon: ReactElement;
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<HsvColor>(() => hexToHsv(props.value ?? "#000000"));
  // The drag's release reads the colour it last moved to, which may not have rendered yet.
  const latest = useRef(draft);
  const move = (next: HsvColor) => {
    latest.current = next;
    setDraft(next);
  };
  const commit = () =>
    props.onChange(hsvToHex(latest.current.h, latest.current.s, latest.current.v));
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) move(hexToHsv(props.value ?? "#000000"));
      }}
    >
      <SharedTooltipTrigger
        label={props.label}
        render={
          <PopoverTrigger
            render={<Button size="icon-xs" variant="ghost" aria-label={props.label} />}
          />
        }
      >
        <span className="flex flex-col items-center gap-px">
          {props.icon}
          <span
            className="h-0.5 w-3.5 rounded-full border border-border"
            style={{ backgroundColor: props.value ?? "transparent" }}
          />
        </span>
      </SharedTooltipTrigger>
      <PopoverPopup side="bottom" align="start" padding="compact" width="sm">
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-6 gap-1.5">
            {SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                aria-label={swatch}
                aria-pressed={props.value === swatch}
                className="size-7 cursor-pointer rounded-md border border-foreground/20 aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-inset"
                style={{ backgroundColor: swatch }}
                onClick={() => {
                  move(hexToHsv(swatch));
                  props.onChange(swatch);
                }}
              />
            ))}
          </div>
          <ColorSaturationValuePlane
            label={props.label}
            value={draft}
            onChange={move}
            onInteractionEnd={commit}
          />
          <ColorHueSlider
            label={gt`${{ label: props.label }} hue`}
            value={draft.h}
            onChange={(h) => move({ ...latest.current, h })}
            onInteractionEnd={commit}
          />
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              move(hexToHsv("#000000"));
              props.onChange(null);
            }}
          >
            {gt`Use the board's color`}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
