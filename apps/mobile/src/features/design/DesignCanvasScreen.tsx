import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { type DesignBoard, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { useCanPinDesignComments, useDesignBoards, useDesignComments } from "../../state/design";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { type DesignBoardHandle, DesignBoardView } from "./DesignBoardView";
import { DesignRevisionSheet } from "./DesignRevisionSheet";
import { DesignCommentSheet, type DesignCommentTarget } from "./DesignCommentSheet";

const GUTTER = 16;

type DesignCanvasScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  /** Shows this board alone, to zoom into, instead of every board in a list. */
  readonly boardId?: string;
}>;

export function DesignCanvasScreen({ route }: DesignCanvasScreenProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const boards = useDesignBoards({ environmentId, threadId });
  const boardId = route.params.boardId ?? null;
  const board = boardId === null ? null : (boards?.find((entry) => entry.id === boardId) ?? null);

  if (board !== null) {
    return (
      <FullScreenBoard
        // A board drawn again under a deleted one's id is another board, even at the same revision.
        key={JSON.stringify([environmentId, threadId, board.id, board.createdAt])}
        environmentId={environmentId}
        board={board}
      />
    );
  }

  return (
    <View className="flex-1 bg-sheet">
      <AppBar title={gt`Design`} onBack={() => navigation.goBack()} />
      {boards === null ? (
        <View className="flex-1 items-center justify-center">
          <AppActivityIndicator />
        </View>
      ) : boardId !== null || boards.length === 0 ? (
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-center text-sm text-foreground-muted">
            <T>
              Ask the agent to design something, or start a message with /design. Its boards appear
              here.
            </T>
          </Text>
        </View>
      ) : (
        <DesignBoardList environmentId={environmentId} threadId={threadId} boards={boards} />
      )}
    </View>
  );
}

function FullScreenBoard(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
}) {
  const { environmentId, board } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const view = useRef<DesignBoardHandle>(null);
  const comments = useDesignComments(environmentId, board);
  const canPin = useCanPinDesignComments(environmentId);
  const canOperate = useAtomValue(serverEnvironment.addDesignComment.permissionAtom(environmentId));
  const supportsRevisions =
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.designRevisions === true;
  const canCompare =
    useAtomValue(serverEnvironment.listDesignRevisions.permissionAtom(environmentId)) &&
    supportsRevisions;
  const [comparing, setComparing] = useState(false);
  const [target, setTarget] = useState<DesignCommentTarget | null>(null);
  const close = () => {
    view.current?.clearSelection();
    setTarget(null);
  };

  const actions: AppBarAction[] = [];
  if (canCompare)
    actions.push({
      icon: "clock",
      accessibilityLabel: gt`Compare revisions`,
      onPress: () => setComparing(true),
    });
  if (canPin)
    actions.push({
      icon: "bubble.left",
      accessibilityLabel: gt`Board comments`,
      onPress: () => {
        if (!comments.isPending) comments.refresh();
        setTarget({ type: "comments", commentId: null });
      },
    });

  return (
    <View className="flex-1 bg-sheet">
      <AppBar title={board.title} onBack={() => navigation.goBack()} actions={actions} />
      <DesignBoardView
        ref={view}
        environmentId={environmentId}
        board={board}
        interaction={{
          comments: comments.data ?? [],
          onMessage: (message) => {
            if (message.type === "pin") {
              setTarget({ type: "comments", commentId: message.commentId });
            } else if (message.element && canPin && canOperate) {
              setTarget({ type: "new", element: message.element, revision: message.revision });
            } else {
              close();
            }
          },
        }}
      />
      {canCompare && comparing ? (
        <DesignRevisionSheet
          environmentId={environmentId}
          board={board}
          onClose={() => setComparing(false)}
        />
      ) : null}
      {target !== null ? (
        <DesignCommentSheet
          environmentId={environmentId}
          board={board}
          target={target}
          comments={comments}
          canOperate={canOperate}
          onClose={close}
        />
      ) : null}
    </View>
  );
}

function DesignBoardList(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly boards: ReadonlyArray<DesignBoard>;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [width, setWidth] = useState(0);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1"
      contentContainerStyle={{
        gap: 24,
        padding: GUTTER,
        paddingBottom: Math.max(insets.bottom, 18) + 18,
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width - GUTTER * 2)}
    >
      {width <= 0
        ? null
        : props.boards.map((board) => {
            // A board narrower than the screen keeps its own size instead of growing past it.
            const cardWidth = Math.min(width, board.width);
            return (
              <Pressable
                key={`${board.id}:${board.createdAt}`}
                accessibilityRole="button"
                accessibilityLabel={board.title}
                className="gap-2 self-center"
                style={{ width: cardWidth }}
                onPress={() =>
                  navigation.navigate("ThreadDesignBoard", {
                    environmentId: String(props.environmentId),
                    threadId: String(props.threadId),
                    boardId: board.id,
                  })
                }
              >
                <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                  {board.title}
                </Text>
                <View
                  pointerEvents="none"
                  className="overflow-hidden rounded-lg border border-border bg-white"
                  style={{ height: Math.round((cardWidth * board.height) / board.width) }}
                >
                  <DesignBoardView environmentId={props.environmentId} board={board} />
                </View>
              </Pressable>
            );
          })}
    </ScrollView>
  );
}
