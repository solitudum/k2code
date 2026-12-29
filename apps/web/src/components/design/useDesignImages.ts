import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard } from "@t3tools/contracts/design";
import { part, plural, useGT, useMessages } from "gt-react";

import { useAssetUrlCreator } from "~/assets/assetUrls";
import { shareFailure, shareImages, type SharePosition } from "~/lib/shareImages";
import { toastManager } from "../ui/toast";
import type { ExportCropRect } from "./designExport.logic";

export interface DesignImage {
  readonly board: DesignBoard;
  readonly fileName: string;
  /** Exports only this part of the board. */
  readonly crop?: ExportCropRect;
}

const loadDesignExport = () => import("./designExport");

/** Under the control that asked, where a menu it opened would be. */
export function sharePositionOf(control: Element): SharePosition {
  const box = control.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
}

export function useDesignImages(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const createAssetUrl = useAssetUrlCreator(environmentId);

  const render = async (images: ReadonlyArray<DesignImage>) => {
    const exporter = await loadDesignExport();
    const files: File[] = [];
    // One at a time: each board needs a canvas of up to 16 million pixels.
    for (const { board, fileName, crop } of images) {
      const png = await exporter.exportBoardPng({
        width: board.width,
        height: board.height,
        ...(crop === undefined ? {} : { crop }),
        refreshAssetUrl: () =>
          createAssetUrl({ _tag: "design-board", threadId: board.threadId, boardId: board.id }),
      });
      files.push(new File([png], fileName, { type: "image/png" }));
    }
    return files;
  };

  const reportFailure = (title: string, description: string) =>
    toastManager.add({ type: "error", title, description });

  const describe = (cause: unknown) => thrownErrorMessage(cause, m) ?? gt`Please try again.`;

  const reportShareFailure = (count: number, description: string) =>
    reportFailure(
      gt`${plural({ count }, { one: "Could not share image", other: "Could not share images" })}`,
      description,
    );

  const offerShare = (files: ReadonlyArray<File>, position: SharePosition) => {
    const count = files.length;
    const toastId = toastManager.add({
      type: "success",
      title: gt`${plural({ count }, { one: "Image ready to share", other: "Images ready to share" })}`,
      timeout: 0,
      actionProps: {
        children: gt({ context: "verb, opens the system share menu" })`Share`,
        onClick: () => {
          toastManager.close(toastId);
          shareImages(files, position).catch((cause: unknown) => {
            const failure = shareFailure(cause);
            if (failure === "dismissed") return;
            reportShareFailure(
              count,
              // Browsers cap how many files, and how large, one share can hold.
              failure === "needs-click"
                ? gt`Your browser refused. Share fewer boards at once, or save them as images.`
                : describe(cause),
            );
          });
        },
      },
    });
  };

  const share = async (images: ReadonlyArray<DesignImage>, position: SharePosition) => {
    let files: ReadonlyArray<File> = [];
    try {
      files = await render(images);
      await shareImages(files, position);
    } catch (cause) {
      const failure = files.length === 0 ? "failed" : shareFailure(cause);
      if (failure === "dismissed") return;
      // A browser only shares soon after a click, and rendering can take longer than that.
      if (failure === "needs-click") offerShare(files, position);
      else reportShareFailure(images.length, describe(cause));
    }
  };

  const save = async (images: ReadonlyArray<DesignImage>) => {
    const count = images.length;
    try {
      const files = await render(images);
      const exporter = await loadDesignExport();
      for (const file of files) exporter.downloadBlob(file, file.name);
      toastManager.add({
        type: "success",
        title: gt`${plural({ count }, { one: part`Saved ${{ count }} image`, other: part`Saved ${{ count }} images` })}`,
      });
    } catch (cause) {
      reportFailure(
        gt`${plural({ count }, { one: "Could not save image", other: "Could not save images" })}`,
        describe(cause),
      );
    }
  };

  return { share, save };
}
