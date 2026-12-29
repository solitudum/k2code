import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard } from "@t3tools/contracts/design";
import { part, plural, useGT } from "gt-react";
import { ImageDownIcon, ShareIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { canShareImages } from "~/lib/shareImages";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { boardExportFileName } from "./designExport.logic";
import { sharePositionOf, useDesignImages } from "./useDesignImages";

export function DesignBoardSelectionBar(props: {
  readonly environmentId: EnvironmentId;
  readonly boards: ReadonlyArray<DesignBoard>;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const { share, save } = useDesignImages(props.environmentId);
  const [busy, setBusy] = useState(false);
  const canShare = canShareImages();
  const count = props.boards.length;
  const clearLabel = gt`Clear selection`;

  const exportBoards = async (control: Element) => {
    const images = props.boards.map((board) => ({
      board,
      fileName: boardExportFileName(board.id, "png"),
    }));
    setBusy(true);
    await (canShare ? share(images, sharePositionOf(control)) : save(images));
    setBusy(false);
  };

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-14 flex justify-center">
      <div
        role="toolbar"
        aria-label={gt`Selected boards`}
        className="pointer-events-auto flex cursor-default items-center gap-1 rounded-lg border bg-popover p-1 shadow-sm"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span className="px-1.5 text-muted-foreground text-xs tabular-nums" aria-live="polite">
          {gt`${plural({ count }, { one: part`${{ count }} board selected`, other: part`${{ count }} boards selected` })}`}
        </span>
        {/* Disabling it would drop the focus that lets Escape clear the selection. */}
        <Button
          size="xs"
          aria-disabled={busy || undefined}
          onClick={busy ? undefined : (event) => void exportBoards(event.currentTarget)}
        >
          {busy ? <Spinner /> : canShare ? <ShareIcon /> : <ImageDownIcon />}
          {canShare
            ? gt({ context: "verb, opens the system share menu" })`Share`
            : gt`${plural({ count }, { one: "Save image", other: "Save images" })}`}
        </Button>
        <SharedTooltipTrigger
          label={clearLabel}
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={clearLabel}
              onClick={props.onClear}
            />
          }
        >
          <XIcon />
        </SharedTooltipTrigger>
      </div>
    </div>
  );
}
