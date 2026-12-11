import type { DesignBoard, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useAssetUrlState } from "../../state/assets";
import { boardPageHtml, boardSource, LOADED_MESSAGE } from "./designBoardPage";

const originOf = (url: string) => /^[a-z][a-z\d+.-]*:\/\/[^/?#]+/i.exec(url)?.[0] ?? "";

function showInPage(view: WebView<object> | null, src: string) {
  view?.injectJavaScript(`window.k2Show(${JSON.stringify(src)}); true;`);
}

export function DesignBoardView(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  /** Fills the screen, pinch-zooms and scrolls, instead of sitting still in a list. */
  readonly zoomable: boolean;
}) {
  const { board } = props;
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "design-board",
    threadId: board.threadId,
    boardId: board.id,
  });
  // Signed URLs are re-minted periodically; the frame takes a new one only for a new revision.
  const [frame, setFrame] = useState<{ readonly revision: number; readonly src: string } | null>(
    null,
  );
  if (asset._tag === "Success" && frame?.revision !== board.revision) {
    setFrame({ revision: board.revision, src: boardSource(asset.url, board.revision) });
  }
  const [generation, setGeneration] = useState(0);
  const pageKey = `${board.width}x${board.height}:${generation}`;
  const [page, setPage] = useState<{ readonly key: string; readonly src: string } | null>(null);
  if (frame !== null && page?.key !== pageKey) setPage({ key: pageKey, src: frame.src });
  const [loaded, setLoaded] = useState(false);
  const webView = useRef<WebView<object>>(null);
  const shown = useRef<string | null>(null);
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
    setLoaded(false);
    setGeneration((value) => value + 1);
  };

  return (
    <View style={{ flex: 1 }}>
      {page === null ? null : (
        <WebView<object>
          key={page.key}
          ref={webView}
          source={{
            html: boardPageHtml(board, page.src, props.zoomable),
            baseUrl: originOf(page.src),
          }}
          accessibilityLabel={board.title}
          style={{ flex: 1, backgroundColor: "transparent" }}
          scrollEnabled={props.zoomable}
          bounces={props.zoomable}
          showsVerticalScrollIndicator={props.zoomable}
          showsHorizontalScrollIndicator={props.zoomable}
          contentInsetAdjustmentBehavior={props.zoomable ? "automatic" : "never"}
          decelerationRate={webViewDecelerationRate}
          overScrollMode={props.zoomable ? "always" : "never"}
          onLoadEnd={() => {
            shown.current = frame?.src ?? page.src;
            if (shown.current !== page.src) showInPage(webView.current, shown.current);
          }}
          onMessage={(event) => {
            if (event.nativeEvent.data === LOADED_MESSAGE) setLoaded(true);
          }}
          onContentProcessDidTerminate={restart}
          onRenderProcessGone={restart}
        />
      )}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
