import { useGT } from "gt-react";
import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTitle } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  type DesignPreviewScope,
  parseCustomPreviewWidth,
  PREVIEW_WIDTH_MAX,
  PREVIEW_WIDTH_MIN,
  PREVIEW_WIDTH_PRESETS,
} from "./designPreview.logic";

const PHONE_ICON_MAX_WIDTH = 599;

export function DesignPreviewSizeMenu(props: {
  readonly width: number | null;
  readonly onWidthChange: (width: number | null) => void;
  readonly scope?: DesignPreviewScope;
  readonly canPreviewSelected?: boolean;
  readonly onScopeChange?: (scope: DesignPreviewScope) => void;
  readonly side?: "top" | "bottom";
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const customInputRef = useRef<HTMLInputElement | null>(null);
  const openingCustomRef = useRef(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState("");

  const active = props.width !== null;
  const side = props.side ?? "top";
  const isPresetWidth =
    props.width !== null &&
    PREVIEW_WIDTH_PRESETS.some((presetWidth) => presetWidth === props.width);
  const isCustomWidth = active && !isPresetWidth;
  const widthMenuValue = props.width === null ? "board" : isPresetWidth ? String(props.width) : "";
  const parsedCustomWidth = parseCustomPreviewWidth(customDraft);

  const previewSizeLabel = gt`Preview size`;
  const triggerAriaLabel =
    props.width === null ? previewSizeLabel : gt`Preview size: ${{ width: props.width }}`;
  const customWidthLabel = gt`Custom width`;

  const presets = [
    { width: 390, label: gt`Phone · 390` },
    { width: 768, label: gt`Tablet · 768` },
    { width: 1280, label: gt`Laptop · 1280` },
    { width: 1440, label: gt`Desktop · 1440` },
  ] as const;

  const openCustom = () => {
    openingCustomRef.current = true;
    setCustomDraft(props.width === null ? "" : String(props.width));
    setCustomOpen(true);
  };

  const applyCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (parsedCustomWidth === null) return;
    props.onWidthChange(parsedCustomWidth);
    setCustomOpen(false);
  };

  const icon =
    props.width !== null && props.width <= PHONE_ICON_MAX_WIDTH ? (
      <SmartphoneIcon />
    ) : (
      <MonitorIcon />
    );

  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open) {
            openingCustomRef.current = false;
            setCustomOpen(false);
          }
        }}
      >
        <SharedTooltipTrigger
          label={previewSizeLabel}
          render={
            <MenuTrigger
              render={
                <Button
                  ref={triggerRef}
                  size={active ? "xs" : "icon-xs"}
                  variant={active ? "secondary" : "ghost"}
                  aria-label={triggerAriaLabel}
                  data-pressed={active ? "" : undefined}
                  onPointerDown={(event) => event.stopPropagation()}
                />
              }
            />
          }
        >
          {icon}
          {props.width === null ? null : <span className="tabular-nums">{props.width}</span>}
        </SharedTooltipTrigger>
        <MenuPopup
          side={side}
          align="end"
          width="content"
          finalFocus={() => {
            if (!openingCustomRef.current) return true;
            openingCustomRef.current = false;
            return false;
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <MenuRadioGroup
            value={widthMenuValue}
            onValueChange={(value) => {
              if (value === "board") {
                props.onWidthChange(null);
                return;
              }
              const nextWidth = Number(value);
              if (Number.isFinite(nextWidth)) props.onWidthChange(nextWidth);
            }}
          >
            <MenuRadioItem value="board" closeOnClick>
              <span className="flex items-center gap-2">
                <span className="flex-1">{gt`Board size`}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
            {presets.map((preset) => (
              <MenuRadioItem key={preset.width} value={String(preset.width)} closeOnClick>
                <span className="flex items-center gap-2">
                  <span className="flex-1 tabular-nums">{preset.label}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuItem onClick={openCustom}>
            <MenuItemLabel>
              {gt({ context: "menu item, opens custom preview width input" })`Custom…`}
            </MenuItemLabel>
            {isCustomWidth ? <MenuItemDetail>{props.width}</MenuItemDetail> : null}
          </MenuItem>
          {props.scope !== undefined && props.onScopeChange !== undefined ? (
            <>
              <MenuSeparator />
              <MenuRadioGroup
                value={props.scope}
                onValueChange={(value) => {
                  if (value === "all" || value === "selected") props.onScopeChange?.(value);
                }}
              >
                <MenuRadioItem value="all" closeOnClick={false}>
                  <span className="flex items-center gap-2">
                    <span className="flex-1">{gt`All boards`}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
                <MenuRadioItem
                  value="selected"
                  disabled={!props.canPreviewSelected}
                  closeOnClick={false}
                >
                  <span className="flex items-center gap-2">
                    <span className="flex-1">{gt`Selected board`}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              </MenuRadioGroup>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <Popover open={customOpen} onOpenChange={setCustomOpen}>
        <PopoverPopup
          anchor={triggerRef}
          side={side}
          align="end"
          padding="compact"
          initialFocus={customInputRef}
          finalFocus={triggerRef}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <form noValidate className="flex flex-col gap-2" onSubmit={applyCustom}>
            <PopoverTitle>{customWidthLabel}</PopoverTitle>
            <div className="flex items-center gap-1.5">
              <div className="w-28">
                <Input
                  ref={customInputRef}
                  type="number"
                  size="compact"
                  font="mono"
                  min={PREVIEW_WIDTH_MIN}
                  max={PREVIEW_WIDTH_MAX}
                  step={1}
                  placeholder={`${PREVIEW_WIDTH_MIN}–${PREVIEW_WIDTH_MAX}`}
                  aria-label={customWidthLabel}
                  value={customDraft}
                  onChange={(event) => setCustomDraft(event.target.value)}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </div>
              <Button size="xs" type="submit" disabled={parsedCustomWidth === null}>
                {gt({ context: "button, applies custom preview width" })`Apply`}
              </Button>
            </div>
          </form>
        </PopoverPopup>
      </Popover>
    </>
  );
}
