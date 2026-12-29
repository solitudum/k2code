import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DESIGN_BRIDGE_TAG, type DesignBoard, type DesignComment } from "@t3tools/contracts/design";
import { T } from "gt-react-native";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useAssetUrlState } from "../../state/assets";
import { boardPageHtml, boardSource, LOADED_MESSAGE, scriptValue } from "./designBoardPage";
import { commentNumbers, parseBoardMessage } from "./designComments";

const originOf = (url: string) => /^[a-z][a-z\d+.-]*:\/\/[^/?#]+/i.exec(url)?.[0] ?? "";

function showInPage(view: WebView<object> | null, src: string) {
  view?.injectJavaScript(`window.k2Show(${scriptValue(src)}); true;`);
}

export interface DesignBoardHandle {
  readonly clearSelection: () => void;
}

export function DesignBoardView({
  ref,
  environmentId,
  board,
  snapshotId,
  interaction,
}: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly snapshotId?: number;
  readonly ref?: Ref<DesignBoardHandle>;
  readonly interaction?: {
    readonly comments: ReadonlyArray<DesignComment>;
    readonly onMessage: (message: NonNullable<ReturnType<typeof parseBoardMessage>>) => void;
  };
}) {
  const zoomable = interaction !== undefined;
  const asset = useAssetUrlState(environmentId, {
    _tag: "design-board",
    threadId: board.threadId,
    boardId: board.id,
    ...(snapshotId === undefined ? {} : { snapshotId }),
  });
  // Signed URLs are re-minted periodically; the frame takes a new one only for a new revision.
  const [frame, setFrame] = useState<{ readonly revision: number; readonly src: string } | null>(
    null,
  );
  if (asset._tag === "Success" && frame?.revision !== board.revision) {
    setFrame({ revision: board.revision, src: boardSource(asset.url, board.revision, zoomable) });
  }
  const [generation, setGeneration] = useState(0);
  const pageKey = `${board.width}x${board.height}:${generation}`;
  const [page, setPage] = useState<{ readonly key: string; readonly src: string } | null>(null);
  if (frame !== null && page?.key !== pageKey) setPage({ key: pageKey, src: frame.src });
  const [loadedPage, setLoadedPage] = useState<string | null>(null);
  const loaded = loadedPage === pageKey;
  const webView = useRef<WebView<object>>(null);
  const shown = useRef<string | null>(null);
  useImperativeHandle(ref, () => ({
    clearSelection: () => {
      const message = { [DESIGN_BRIDGE_TAG]: 1, type: "select", elementId: null };
      webView.current?.injectJavaScript(`window.k2Post?.(${scriptValue(message)}); true;`);
    },
  }));
  const numbers = commentNumbers(interaction?.comments ?? []);
  const pins = interaction?.comments
    .filter((comment) => comment.status === "open")
    .map(({ id, anchor }) => ({ id, number: numbers.get(id) ?? 0, ...anchor }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the host overlay without reloading the zoomed WebView
  useEffect(() => {
    if (loaded && pins)
      webView.current?.injectJavaScript(`window.k2Pins(${scriptValue(pins)}); true;`);
  }, [loaded, pins]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swaps a new revision into the loaded page, which keeps its zoom and scroll
  useEffect(() => {
    if (frame === null || shown.current === null || shown.current === frame.src) return;
    shown.current = frame.src;
    showInPage(webView.current, frame.src);
  }, [frame]);
  // The pinned URL may have expired by the time a backgrounded page is killed.
  const restart = () => {
    shown.current = null;
    setFrame(null);
    setGeneration((value) => value + 1);
  };

  return (
    <View style={{ flex: 1 }}>
      {page === null ? null : (
        <WebView<object>
          key={page.key}
          ref={webView}
          source={{
            html: boardPageHtml(board, page.src, zoomable),
            baseUrl: originOf(page.src),
          }}
          accessibilityLabel={board.title}
          style={{ flex: 1, backgroundColor: "transparent" }}
          scrollEnabled={zoomable}
          bounces={zoomable}
          showsVerticalScrollIndicator={zoomable}
          showsHorizontalScrollIndicator={zoomable}
          contentInsetAdjustmentBehavior={zoomable ? "automatic" : "never"}
          decelerationRate={webViewDecelerationRate}
          overScrollMode={zoomable ? "always" : "never"}
          onLoadEnd={() => {
            shown.current = frame?.src ?? page.src;
            if (shown.current !== page.src) showInPage(webView.current, shown.current);
          }}
          onMessage={(event) => {
            const data = event.nativeEvent.data;
            if (data === LOADED_MESSAGE) {
              setLoadedPage(page.key);
            } else if (interaction) {
              const message = parseBoardMessage(data, board.revision);
              if (message) interaction.onMessage(message);
            }
          }}
          onContentProcessDidTerminate={restart}
          onRenderProcessGone={restart}
        />
      )}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          {asset._tag === "Failure" && !page ? (
            <Text className="text-sm text-foreground-muted">
              <T>Preview unavailable</T>
            </Text>
          ) : (
            <AppActivityIndicator />
          )}
        </View>
      )}
    </View>
  );
}
