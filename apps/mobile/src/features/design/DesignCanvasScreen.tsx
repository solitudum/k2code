import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { type DesignBoard, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useDesignBoards } from "../../state/design";
import { DesignBoardView } from "./DesignBoardView";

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

  return (
    <View className="flex-1 bg-sheet">
      <AppBar title={board?.title ?? gt`Design`} onBack={() => navigation.goBack()} />
      {boards === null ? (
        <View className="flex-1 items-center justify-center">
          <AppActivityIndicator />
        </View>
      ) : board !== null ? (
        <DesignBoardView environmentId={environmentId} board={board} zoomable />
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
                key={board.id}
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
                  <DesignBoardView
                    environmentId={props.environmentId}
                    board={board}
                    zoomable={false}
                  />
                </View>
              </Pressable>
            );
          })}
    </ScrollView>
  );
}
