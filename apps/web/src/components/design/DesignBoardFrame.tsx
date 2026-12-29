import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard } from "@t3tools/contracts/design";
import { useGT } from "gt-react";
import { useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { cn } from "~/lib/utils";
import { frameRevision } from "./designCanvas.logic";
import type { DesignFrameEntry, DesignSurface } from "./designExport.logic";

interface FrameDocument {
  readonly key: string;
  readonly src: string;
}

export function DesignBoardFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly snapshotId?: number | undefined;
  readonly selected?: boolean;
  readonly ownRevisions?: ReadonlySet<number> | undefined;
  readonly reload?: number;
  readonly locked: boolean;
  readonly frames?: React.RefObject<Map<Window, DesignFrameEntry>>;
  readonly surface?: DesignSurface;
}) {
  const { board } = props;
  const gt = useGT();
  const assetUrl = useLongLivedAssetUrl(props.environmentId, {
    _tag: "design-board",
    threadId: board.threadId,
    boardId: board.id,
    ...(props.snapshotId === undefined ? {} : { snapshotId: props.snapshotId }),
  });
  const [documents, setDocuments] = useState<{
    readonly revision: number;
    readonly shown: FrameDocument | null;
    readonly pending: FrameDocument | null;
  }>({
    revision: board.revision,
    shown: null,
    pending: null,
  });
  const revision = frameRevision({
    loaded: documents.revision,
    current: board.revision,
    own: props.ownRevisions ?? new Set(),
  });
  const key =
    props.snapshotId === undefined
      ? `${revision}:${props.reload}:${props.locked}`
      : `snapshot:${props.snapshotId}`;
  if (key !== (documents.pending ?? documents.shown)?.key && assetUrl._tag === "Success") {
    const url = new URL(assetUrl.url);
    url.searchParams.set("r", String(revision));
    if (props.reload && props.reload > 0) url.searchParams.set("n", String(props.reload));
    if (props.locked) url.searchParams.set("ro", "1");
    setDocuments({
      revision,
      shown: documents.shown,
      pending: documents.shown?.key === key ? null : { key, src: url.href },
    });
  }

  const { frames, surface } = props;
  const register = (frame: HTMLIFrameElement | null) => {
    const window = frame?.contentWindow;
    if (!window || !frames || !surface) return;
    frames.current.set(window, { boardId: board.id, surface });
    return () => {
      frames.current.delete(window);
    };
  };
  // The previous revision stays on screen until the next one has loaded.
  const promote = (document: FrameDocument) =>
    setDocuments((current) =>
      current.pending?.key === document.key
        ? { ...current, shown: document, pending: null }
        : current,
    );

  return (
    <div
      className="absolute overflow-hidden bg-white"
      style={{
        left: board.x,
        top: board.y,
        width: board.width,
        height: board.height,
        // Divided by the zoom so the outline keeps its screen width at any zoom.
        boxShadow: props.selected
          ? "0 0 0 calc(2px / var(--design-zoom)) var(--color-primary)"
          : "0 0 0 calc(1px / var(--design-zoom)) var(--color-border), 0 calc(4px / var(--design-zoom)) calc(16px / var(--design-zoom)) rgb(0 0 0 / 0.16)",
      }}
    >
      {props.snapshotId !== undefined && assetUrl._tag === "Failure" && !documents.shown ? (
        <div className="grid size-full place-items-center bg-muted text-muted-foreground">{gt`Design history is unavailable.`}</div>
      ) : null}
      {[documents.shown, documents.pending].map((document) =>
        document === null ? null : (
          <iframe
            key={document.key}
            ref={register}
            src={document.src}
            onLoad={() => promote(document)}
            title={board.title}
            inert={props.snapshotId !== undefined}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className={cn(
              "absolute inset-0 size-full border-0",
              document === documents.pending &&
                documents.shown !== null &&
                "pointer-events-none opacity-0",
            )}
          />
        ),
      )}
    </div>
  );
}
