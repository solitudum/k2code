import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignSelectedElement } from "@t3tools/contracts/design";
import { useGT } from "gt-react";
import { ArrowUpLeftIcon, CopyIcon, ImageDownIcon, ShareIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { useDesignBoardExport } from "./DesignBoardActions";

export function DesignElementActions(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly element: DesignSelectedElement;
  readonly left: number | string;
  readonly top: number | string;
  readonly onSelectParent: () => void;
}) {
  const gt = useGT();
  const {
    busy,
    copySupported,
    copyUnavailableReason,
    canShare,
    shareElementPng,
    saveElementPng,
    copyElementPng,
  } = useDesignBoardExport(props.environmentId, props.board);

  const copyLabel = gt`Copy image`;
  const copyTooltip = copySupported ? copyLabel : copyUnavailableReason;
  const saveLabel = gt`Save image`;
  const shareLabel = gt`Share image`;
  const parentLabel = gt`Select the enclosing element`;

  return (
    <div
      className="absolute flex cursor-default items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-sm"
      style={{ left: props.left, top: props.top }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={parentLabel}
            onClick={props.onSelectParent}
          />
        }
        label={parentLabel}
      >
        <ArrowUpLeftIcon />
      </SharedTooltipTrigger>
      {canShare ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={shareLabel}
              disabled={busy !== null}
              onClick={(event) => shareElementPng(event.currentTarget, props.element)}
            />
          }
          label={shareLabel}
        >
          {busy === "share-png" ? <Spinner /> : <ShareIcon />}
        </SharedTooltipTrigger>
      ) : null}
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={copyLabel}
            aria-disabled={busy !== null || !copySupported || undefined}
            onClick={
              copySupported && busy === null ? () => copyElementPng(props.element) : undefined
            }
          />
        }
        label={copyTooltip}
      >
        {busy === "copy-png" ? <Spinner /> : <CopyIcon />}
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={saveLabel}
            disabled={busy !== null}
            onClick={() => saveElementPng(props.element)}
          />
        }
        label={saveLabel}
      >
        {busy === "save-png" ? <Spinner /> : <ImageDownIcon />}
      </SharedTooltipTrigger>
    </div>
  );
}
