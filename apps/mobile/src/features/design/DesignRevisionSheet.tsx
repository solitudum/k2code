import { useAtomValue } from "@effect/atom-react";
import {
  designRevisionAuthor,
  designRevisionLabel,
  designRevisionStylesNote,
} from "@t3tools/client-runtime/contract-labels";
import { resolveDesignComparison } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignBoardRevision } from "@t3tools/contracts/design";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { type GestureResponderEvent, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DesignBoardView } from "./DesignBoardView";

export function DesignRevisionSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, board, onClose } = props;
  const paddingBottom = useSheetContentBottomInset();
  const { data, error, refresh, isPending } = useEnvironmentQuery(
    serverEnvironment.designRevisions({
      environmentId,
      input: { threadId: board.threadId, boardId: board.id },
    }),
  );
  const current = data?.[0];
  const stale =
    current && (current.revision !== board.revision || current.createdAt !== board.createdAt);
  const canRestore = useAtomValue(
    serverEnvironment.restoreDesignRevision.permissionAtom(environmentId),
  );
  const restore = useAtomCommand(serverEnvironment.restoreDesignRevision, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const confirm = (revision: DesignBoardRevision) => {
    if (!canRestore || stale || busy || !current || isPending) return;
    const confirmation = gt`This creates a new revision. You can restore the current revision later.`;
    Dialog.confirm({
      title: gt`Restore revision ${{ number: revision.revision }}?`,
      message: revision.sharedStylesChanged
        ? `${confirmation}\n\n${m(designRevisionStylesNote)}`
        : confirmation,
      confirmText: gt`Restore`,
      onConfirm: async () => {
        setBusy(true);
        const result = await restore({
          environmentId,
          input: {
            threadId: board.threadId,
            boardId: board.id,
            snapshotId: revision.snapshotId,
            baseRevision: current.revision,
          },
        });
        setBusy(false);
        if (result._tag === "Success") onClose();
        else
          Dialog.alert(
            gt`Could not restore revision`,
            formatEnvironmentQueryError(result.cause, m),
          );
      },
    });
  };

  return (
    <Sheet title={gt`Compare revisions`} onClose={onClose} dismissDisabled={busy}>
      <NativeScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom, gap: 12 }}
      >
        {error || stale ? (
          <>
            <ErrorBanner
              message={error ?? gt`This board changed. Refresh to compare the latest revision.`}
            />
            <Button label={gt`Refresh`} onPress={refresh} />
          </>
        ) : null}
        {busy || (!data && !error) ? <AppActivityIndicator /> : null}
        {data && current && data[1] ? (
          <CompareRevisions
            key={`${current.id}:${current.createdAt}`}
            environmentId={environmentId}
            revisions={data}
            current={current}
            onRestore={canRestore && !stale && !busy && !isPending ? confirm : undefined}
          />
        ) : data ? (
          <View className="gap-3">
            {current ? <RevisionDetails revision={current} /> : null}
            <Text className="text-sm text-foreground-muted">{gt`No earlier revisions available.`}</Text>
          </View>
        ) : null}
      </NativeScrollView>
    </Sheet>
  );
}

function CompareRevisions(props: {
  readonly environmentId: EnvironmentId;
  readonly revisions: ReadonlyArray<DesignBoardRevision>;
  readonly current: DesignBoardRevision;
  readonly onRestore: ((revision: DesignBoardRevision) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [beforeRevision, setBeforeRevision] = useState<number>();
  const [afterRevision, setAfterRevision] = useState<number>();
  const { before, after } = resolveDesignComparison(
    props.revisions,
    props.current,
    beforeRevision,
    afterRevision,
  );
  const [sideBySide, setSideBySide] = useState(false);
  return (
    <>
      <View className="flex-row gap-3">
        <RevisionPicker
          label={gt`Before`}
          revision={before}
          revisions={props.revisions}
          onSelect={setBeforeRevision}
        />
        <RevisionPicker
          label={gt`After`}
          revision={after}
          revisions={props.revisions}
          onSelect={setAfterRevision}
        />
      </View>
      {before.sharedStylesChanged || after.sharedStylesChanged ? (
        <Text className="text-sm text-foreground-muted">{m(designRevisionStylesNote)}</Text>
      ) : null}
      <ComparisonStage
        environmentId={props.environmentId}
        before={before}
        after={after}
        sideBySide={sideBySide}
      />
      <Button
        fullWidth
        size="compact"
        label={sideBySide ? gt`Slider` : gt`Side by side`}
        onPress={() => setSideBySide(!sideBySide)}
      />
      {props.onRestore
        ? [before, after].map((item, index) =>
            item.revision === props.current.revision ||
            (index === 1 && item.snapshotId === before.snapshotId) ? null : (
              <Button
                fullWidth
                tone="text"
                icon="arrow.uturn.backward"
                key={item.snapshotId}
                label={gt`Restore revision ${{ number: item.revision }}`}
                onPress={() => props.onRestore?.(item)}
              />
            ),
          )
        : null}
    </>
  );
}

const revisionDate = (revision: DesignBoardRevision) =>
  new Date(revision.updatedAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

function RevisionDetails({ revision }: { readonly revision: DesignBoardRevision }) {
  const m = useMessages();
  return (
    <View>
      <Text className="text-sm text-foreground" numberOfLines={1}>
        {designRevisionLabel(revision, m)}
      </Text>
      <Text className="text-xs text-foreground-muted">{designRevisionAuthor(revision, m)}</Text>
      <Text className="text-xs text-foreground-muted">{revisionDate(revision)}</Text>
    </View>
  );
}

function RevisionPicker(props: {
  readonly label: string;
  readonly revision: DesignBoardRevision;
  readonly revisions: ReadonlyArray<DesignBoardRevision>;
  readonly onSelect: (revision: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <View className="flex-1 gap-1">
      <Menu
        accessibilityLabel={`${props.label}: ${gt`Revision ${{ revision: props.revision.revision }}`}`}
        actions={props.revisions.map((item) => ({
          id: String(item.snapshotId),
          title: `${gt`Revision ${{ revision: item.revision }}`}: ${designRevisionLabel(item, m)}`,
          subtitle: `${designRevisionAuthor(item, m)} (${revisionDate(item)})`,
          state: item.snapshotId === props.revision.snapshotId ? "on" : "off",
        }))}
        onPressAction={({ nativeEvent }) => {
          const item = props.revisions.find(
            (entry) => String(entry.snapshotId) === nativeEvent.event,
          );
          if (item) props.onSelect(item.revision);
        }}
      >
        <View className="min-h-11 flex-row items-center justify-between gap-1 rounded-xl bg-secondary px-3">
          <Text className="shrink font-t3-medium text-sm text-secondary-foreground">
            {props.label}: {props.revision.revision}
          </Text>
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-secondary-foreground"
          />
        </View>
      </Menu>
      <RevisionDetails revision={props.revision} />
    </View>
  );
}

function ComparisonStage(props: {
  readonly environmentId: EnvironmentId;
  readonly before: DesignBoardRevision;
  readonly after: DesignBoardRevision;
  readonly sideBySide: boolean;
}) {
  const gt = useGT();
  const { before, after, sideBySide } = props;
  const [width, setWidth] = useState(0);
  const [position, setPosition] = useState(0.5);
  const maxWidth = Math.max(before.width, after.width);
  const maxHeight = Math.max(before.height, after.height);
  const pane = sideBySide ? width / 2 : width;
  const scale = Math.min(1, pane / maxWidth, 480 / maxHeight);
  const height = Math.ceil(maxHeight * scale);
  const split = Math.round(width * position);
  const slide = (event: GestureResponderEvent) => {
    if (width > 0) setPosition(Math.min(1, Math.max(0, event.nativeEvent.locationX / width)));
  };
  return (
    <View
      className="overflow-hidden rounded-xl bg-secondary"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ height: Math.max(48, height) }}
    >
      {width > 0
        ? (["before", "after"] as const).map((side) => {
            const item = props[side];
            const left = side === "before" ? 0 : sideBySide ? pane : split;
            const visible = sideBySide ? pane : side === "before" ? split : width - split;
            return (
              <View
                key={side}
                pointerEvents="none"
                className="absolute inset-y-0 overflow-hidden"
                style={{ left, width: visible }}
              >
                <View
                  className="absolute"
                  style={{
                    left: (pane - maxWidth * scale) / 2 - (sideBySide ? 0 : left),
                    top: (Math.max(48, height) - height) / 2,
                    width: item.width * scale,
                    height: Math.ceil(item.height * scale),
                  }}
                >
                  <DesignBoardView
                    key={item.snapshotId}
                    environmentId={props.environmentId}
                    board={item}
                    snapshotId={item.snapshotId}
                  />
                </View>
              </View>
            );
          })
        : null}
      {sideBySide ? (
        <View className="absolute inset-y-0 left-1/2 w-px bg-border" />
      ) : (
        <View
          className="absolute inset-0"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={gt`Compare revisions`}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(position * 100) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) =>
            setPosition(
              Math.min(
                1,
                Math.max(0, position + (nativeEvent.actionName === "increment" ? 0.1 : -0.1)),
              ),
            )
          }
          onStartShouldSetResponder={() => true}
          onResponderGrant={slide}
          onResponderMove={slide}
        >
          <View
            pointerEvents="none"
            className="absolute inset-y-0 w-0.5 items-center justify-center bg-primary"
            style={{ left: split - 1 }}
          >
            <View className="size-8 items-center justify-center rounded-full bg-primary">
              <Text className="text-lg text-primary-foreground">↔</Text>
            </View>
          </View>
        </View>
      )}
    </View>
  );
}
