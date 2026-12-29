import { thrownErrorMessage, translatableError } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignSelectedElement } from "@t3tools/contracts/design";
import { msg, useGT, useMessages } from "gt-react";
import {
  CopyIcon,
  HistoryIcon,
  DownloadIcon,
  ImageDownIcon,
  ImageIcon,
  Maximize2Icon,
  ShareIcon,
  SquareDashedMousePointerIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { canShareImages } from "~/lib/shareImages";
import { focusedClipboard } from "~/threadPopoutStore";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { DesignCodeMenu } from "./DesignCodeMenu";
import type { DesignCodeTarget } from "./designCode.logic";
import {
  boardExportFileName,
  elementExportFileName,
  type ExportCropRect,
} from "./designExport.logic";
import { sharePositionOf, useDesignImages } from "./useDesignImages";

type ExportTask = "save-png" | "copy-png" | "share-png" | "save-html" | null;
type ExportState = readonly [ExportTask, (task: ExportTask) => void];

function canCopyBoardImage(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.desktopBridge?.writeClipboardPng === "function") return true;
  return typeof ClipboardItem !== "undefined" && typeof focusedClipboard()?.write === "function";
}

function isInsecureClipboardContext(): boolean {
  return typeof window !== "undefined" && !window.isSecureContext;
}

async function writeBoardPngToClipboard(renderPng: () => Promise<Blob>): Promise<void> {
  const desktop = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (typeof desktop?.writeClipboardPng === "function") {
    const png = await renderPng();
    await desktop.writeClipboardPng(new Uint8Array(await png.arrayBuffer()));
    return;
  }
  const clipboard = focusedClipboard();
  if (!clipboard?.write || typeof ClipboardItem === "undefined") {
    throw translatableError(
      msg("Image copying requires a secure browser connection or the desktop app."),
    );
  }
  // Start the clipboard write inside the click gesture; Safari rejects writes after an await.
  let renderError: unknown;
  let renderFailed = false;
  const pngPromise = renderPng().catch((cause: unknown) => {
    renderError = cause;
    renderFailed = true;
    throw cause;
  });
  void pngPromise.catch(() => undefined);
  try {
    await clipboard.write([new ClipboardItem({ "image/png": pngPromise })]);
  } catch (cause) {
    throw renderFailed ? renderError : cause;
  }
}

const loadDesignExport = () => import("./designExport");

export function useDesignBoardExport(environmentId: EnvironmentId, board: DesignBoard) {
  const task = useState<ExportTask>(null);
  return useExportActions(environmentId, board, task);
}

function useExportActions(environmentId: EnvironmentId, board: DesignBoard, task: ExportState) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = task;
  const refreshAssetUrl = useAssetUrlRefresh(environmentId, {
    _tag: "design-board",
    threadId: board.threadId,
    boardId: board.id,
  });
  const { share } = useDesignImages(environmentId);
  const copySupported = canCopyBoardImage();
  const copyUnavailableReason = isInsecureClipboardContext()
    ? gt`Image copying requires a secure browser connection or the desktop app.`
    : gt`Image copying is unavailable in this browser.`;
  const copyUnavailableBadge = isInsecureClipboardContext() ? gt`Requires HTTPS` : gt`Unavailable`;

  const savePngImage = (fileName: string, crop?: ExportCropRect) => {
    if (busy !== null) return;
    setBusy("save-png");
    void loadDesignExport()
      .then(async (exporter) => {
        const blob = await exporter.exportBoardPng({
          width: board.width,
          height: board.height,
          ...(crop === undefined ? {} : { crop }),
          refreshAssetUrl,
        });
        exporter.downloadBlob(blob, fileName);
      })
      .then(
        () => {
          toastManager.add({
            type: "success",
            title: gt`Saved ${{ fileName }}`,
          });
        },
        (cause: unknown) => {
          toastManager.add({
            type: "error",
            title: gt`Could not save image`,
            description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
          });
        },
      )
      .finally(() => setBusy(null));
  };

  const copyPngImage = (successTitle: string, crop?: ExportCropRect) => {
    if (busy !== null || !copySupported) return;
    setBusy("copy-png");
    void writeBoardPngToClipboard(() =>
      loadDesignExport().then((exporter) =>
        exporter.exportBoardPng({
          width: board.width,
          height: board.height,
          ...(crop === undefined ? {} : { crop }),
          refreshAssetUrl,
        }),
      ),
    )
      .then(
        () => {
          toastManager.add({
            type: "success",
            title: successTitle,
          });
        },
        (cause: unknown) => {
          toastManager.add({
            type: "error",
            title: gt`Could not copy image`,
            description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
          });
        },
      )
      .finally(() => setBusy(null));
  };

  const sharePngImage = async (control: Element, fileName: string, crop?: ExportCropRect) => {
    if (busy !== null) return;
    setBusy("share-png");
    await share(
      [{ board, fileName, ...(crop === undefined ? {} : { crop }) }],
      sharePositionOf(control),
    );
    setBusy(null);
  };

  const sharePng = (control: Element) =>
    void sharePngImage(control, boardExportFileName(board.id, "png"));
  const shareElementPng = (
    control: Element,
    element: Pick<DesignSelectedElement, "id" | "tagName" | "rect">,
  ) => void sharePngImage(control, elementExportFileName(board.id, element), element.rect);
  const savePng = () => savePngImage(boardExportFileName(board.id, "png"));
  const copyPng = () => copyPngImage(gt`Copied board image`);
  const saveElementPng = (element: Pick<DesignSelectedElement, "id" | "tagName" | "rect">) =>
    savePngImage(elementExportFileName(board.id, element), element.rect);
  const copyElementPng = (element: Pick<DesignSelectedElement, "rect">) =>
    copyPngImage(gt`Copied element image`, element.rect);

  const saveHtml = () => {
    if (busy !== null) return;
    setBusy("save-html");
    const fileName = boardExportFileName(board.id, "html");
    void loadDesignExport()
      .then(async (exporter) => {
        const html = await exporter.fetchBoardSourceHtml(refreshAssetUrl);
        exporter.downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), fileName);
      })
      .catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not save file`,
          description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
        });
      })
      .finally(() => setBusy(null));
  };

  return {
    busy,
    copySupported,
    copyUnavailableReason,
    copyUnavailableBadge,
    canShare: canShareImages(),
    sharePng,
    shareElementPng,
    savePng,
    copyPng,
    saveElementPng,
    copyElementPng,
    saveHtml,
  };
}

interface BoardActions {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly canWrite: boolean;
  readonly picked: boolean;
  /** Absent while the canvas previews other sizes, when boards can't be selected. */
  readonly onTogglePicked: (() => void) | undefined;
  readonly onCompare: (() => void) | undefined;
  readonly onFullscreen: () => void;
  readonly onDelete: () => void;
  readonly onCode: (target: DesignCodeTarget) => void;
}

export function DesignBoardLabel(props: {
  readonly actions: BoardActions | null;
  readonly actionsInside: boolean;
  readonly className: string;
  readonly style: React.CSSProperties;
  readonly onPointerDown: React.PointerEventHandler<HTMLDivElement> | undefined;
  readonly children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  // Leaving the label unmounts the buttons while an export may still be running.
  const task = useState<ExportTask>(null);
  const { actions } = props;
  return (
    <div
      className={props.className}
      style={props.style}
      onPointerDown={props.onPointerDown}
      onPointerEnter={actions ? () => setHovered(true) : undefined}
      onPointerLeave={actions ? () => setHovered(false) : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      role="group"
      aria-label={actions?.board.title}
      tabIndex={actions ? 0 : undefined}
    >
      {props.children}
      {actions && (hovered || focused || popupOpen) ? (
        <span
          className={cn(
            "absolute end-0 flex cursor-default items-center gap-0.5 rounded-lg bg-background p-0.5",
            !hovered &&
              !popupOpen &&
              "pointer-events-none opacity-0 group-focus-visible:pointer-events-auto group-focus-visible:opacity-100 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100",
            props.actionsInside ? "bottom-0.5" : "bottom-full",
          )}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <DesignBoardHoverActions {...actions} task={task} onPopupChange={setPopupOpen} />
        </span>
      ) : null}
    </div>
  );
}

function DesignBoardHoverActions(
  props: BoardActions & {
    readonly task: ExportState;
    readonly onPopupChange: (open: boolean) => void;
  },
) {
  const gt = useGT();
  const {
    busy,
    copySupported,
    copyUnavailableBadge,
    canShare,
    sharePng,
    savePng,
    copyPng,
    saveHtml,
  } = useExportActions(props.environmentId, props.board, props.task);
  const imageBusy = busy === "save-png" || busy === "copy-png";
  const fullscreenLabel = gt({ context: "verb, opens board in full screen" })`Full screen`;
  const compareLabel = gt`Compare revisions`;
  const shareLabel = gt`Share image`;
  const exportImageLabel = gt`Export image`;
  const downloadHtmlLabel = gt`Download HTML`;
  const deleteBoardLabel = gt`Delete board`;

  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={fullscreenLabel}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={props.onFullscreen}
          />
        }
        label={fullscreenLabel}
      >
        <Maximize2Icon />
      </SharedTooltipTrigger>
      {props.onCompare ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={compareLabel}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={props.onCompare}
            />
          }
          label={compareLabel}
        >
          <HistoryIcon />
        </SharedTooltipTrigger>
      ) : null}
      {canShare ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={shareLabel}
              disabled={busy !== null}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => sharePng(event.currentTarget)}
            />
          }
          label={shareLabel}
        >
          {busy === "share-png" ? <Spinner /> : <ShareIcon />}
        </SharedTooltipTrigger>
      ) : null}
      <DesignCodeMenu compact onChoose={props.onCode} onOpenChange={props.onPopupChange} />
      <Menu onOpenChange={props.onPopupChange}>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={exportImageLabel}
                  disabled={imageBusy}
                  onPointerDown={(event) => event.stopPropagation()}
                />
              }
            />
          }
          label={exportImageLabel}
        >
          {imageBusy ? <Spinner /> : <ImageIcon />}
        </SharedTooltipTrigger>
        <MenuPopup align="end" width="content" onPointerDown={(event) => event.stopPropagation()}>
          <MenuItem disabled={busy !== null} onClick={savePng}>
            <ImageDownIcon />
            <MenuItemLabel>{gt`Save as PNG`}</MenuItemLabel>
          </MenuItem>
          <MenuItem disabled={busy !== null || !copySupported} onClick={copyPng}>
            <CopyIcon />
            <MenuItemLabel>{gt`Copy as PNG`}</MenuItemLabel>
            {copySupported ? null : <MenuItemDetail>{copyUnavailableBadge}</MenuItemDetail>}
          </MenuItem>
          {props.onTogglePicked ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={props.onTogglePicked}>
                <SquareDashedMousePointerIcon />
                <MenuItemLabel>
                  {props.picked ? gt`Deselect board` : gt`Select board`}
                </MenuItemLabel>
                <MenuItemDetail>{gt`Shift-click`}</MenuItemDetail>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={downloadHtmlLabel}
            disabled={busy === "save-html"}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={saveHtml}
          />
        }
        label={downloadHtmlLabel}
      >
        {busy === "save-html" ? <Spinner /> : <DownloadIcon />}
      </SharedTooltipTrigger>
      {props.canWrite ? (
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={deleteBoardLabel}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={props.onDelete}
            />
          }
          label={deleteBoardLabel}
        >
          <Trash2Icon />
        </SharedTooltipTrigger>
      ) : null}
    </>
  );
}
