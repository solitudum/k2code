import { LegendList } from "@legendapp/list/react-native";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DESIGN_COMMENT_TEXT_MAX_CHARS,
  DesignAddCommentInput,
  type DesignBoard,
  type DesignComment,
  type DesignCommentId,
  type DesignSelectedElement,
} from "@t3tools/contracts/design";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { Sheet } from "../../components/ui/Sheet";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { type EnvironmentQueryView, formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { commentAnchor, commentNumbers } from "./designComments";

export type DesignCommentTarget =
  | { readonly type: "new"; readonly element: DesignSelectedElement; readonly revision: number }
  | { readonly type: "comments"; readonly commentId: DesignCommentId | null };

const validComment = Schema.is(DesignAddCommentInput);

function ElementPreview(props: { readonly tag: string | null; readonly text: string }) {
  return (
    <View className="flex-row items-center gap-2">
      {props.tag ? (
        <Text className="max-w-[40%] font-mono text-xs text-primary-text" numberOfLines={1}>
          {`<${props.tag}>`}
        </Text>
      ) : null}
      <Text className="flex-1 text-sm text-foreground-muted" numberOfLines={2}>
        {props.text}
      </Text>
    </View>
  );
}

export function DesignCommentSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly board: DesignBoard;
  readonly target: DesignCommentTarget;
  readonly comments: EnvironmentQueryView<ReadonlyArray<DesignComment>>;
  readonly canOperate: boolean;
  readonly onClose: () => void;
}) {
  const { environmentId, board, target, comments, canOperate, onClose } = props;
  const gt = useGT();
  const m = useMessages();
  const paddingBottom = useSheetContentBottomInset();
  const add = useAtomCommand(serverEnvironment.addDesignComment, { reportFailure: false });
  const setStatus = useAtomCommand(serverEnvironment.setDesignCommentStatus, {
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.removeDesignComment, { reportFailure: false });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mutate = async (
    failureTitle: string,
    run: () => Promise<AtomCommandResult<unknown, unknown>>,
    closeOnSuccess: boolean,
  ) => {
    if (!canOperate || pending.current) return;
    pending.current = true;
    setBusy(true);
    const result = await run();
    pending.current = false;
    setBusy(false);
    if (result._tag === "Failure") {
      Dialog.alert(failureTitle, formatEnvironmentQueryError(result.cause, m));
      return;
    }
    comments.refresh();
    if (closeOnSuccess) onClose();
  };

  if (target.type === "new") {
    const { element } = target;
    const input = {
      threadId: board.threadId,
      boardId: board.id,
      elementId: element.id,
      anchor: commentAnchor(board, element.rect),
      elementTag: element.tagName.toLowerCase().slice(0, 32),
      elementText: element.text.trim().slice(0, 200),
      text: text.trim(),
    };
    const stale = board.revision !== target.revision;
    const canPin = !stale && validComment(input);
    const pin = () => {
      if (canPin) void mutate(gt`Could not pin comment`, () => add({ environmentId, input }), true);
    };
    return (
      <Sheet title={gt`Pin comment`} onClose={onClose} dismissDisabled={busy}>
        <KeyboardSheetBody
          toolbar={
            <>
              <Button label={gt`Cancel`} tone="text" disabled={busy} onPress={onClose} />
              <View className="flex-1" />
              {canOperate ? (
                <Button
                  label={gt`Pin comment`}
                  tone="primary"
                  disabled={!canPin}
                  loading={busy}
                  onPress={pin}
                />
              ) : null}
            </>
          }
        >
          <View className="min-h-0 flex-1 gap-3">
            <ElementPreview tag={element.tagName} text={input.elementText} />
            {stale ? (
              <ErrorBanner message={gt`The board changed. Select the element again.`} />
            ) : null}
            {canOperate ? (
              <TextInput
                autoFocus
                multiline
                scrollEnabled
                editable={!busy}
                maxLength={DESIGN_COMMENT_TEXT_MAX_CHARS}
                textAlignVertical="top"
                placeholder={gt`Leave a comment...`}
                accessibilityLabel={gt({ context: "noun, field label" })`Comment`}
                value={text}
                onChangeText={setText}
                className="min-h-0 flex-1"
              />
            ) : null}
          </View>
        </KeyboardSheetBody>
      </Sheet>
    );
  }

  const all = comments.data ?? [];
  const numbers = commentNumbers(all);
  const rows = target.commentId === null ? all : all.filter((item) => item.id === target.commentId);
  const disabled = busy || comments.isPending;
  const toggle = (comment: DesignComment) => {
    const input = {
      threadId: board.threadId,
      commentId: comment.id,
      status: comment.status === "open" ? "resolved" : "open",
    } as const;
    void mutate(gt`Could not update comment`, () => setStatus({ environmentId, input }), false);
  };
  const confirmDelete = (comment: DesignComment) => {
    Dialog.confirm({
      title: gt`Delete comment?`,
      message: comment.text,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        const input = { threadId: board.threadId, commentId: comment.id };
        void mutate(
          gt`Could not delete comment`,
          () => remove({ environmentId, input }),
          target.commentId !== null,
        );
      },
    });
  };

  return (
    <Sheet
      title={target.commentId === null ? gt`Board comments` : gt`Pinned comment`}
      onClose={onClose}
      dismissDisabled={busy}
    >
      <LegendList
        data={rows}
        renderScrollComponent={NativeScrollView}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom }}
        estimatedItemSize={172}
        keyExtractor={(item) => item.id}
        extraData={{ canOperate, disabled, all }}
        ListEmptyComponent={
          comments.error !== null ? (
            <View className="gap-3">
              <ErrorBanner message={comments.error} />
              <Button label={gt`Retry`} onPress={comments.refresh} />
            </View>
          ) : comments.isPending ? (
            <AppActivityIndicator />
          ) : (
            <Text className="py-6 text-center text-sm text-foreground-muted">
              <T>No comments here yet.</T>
            </Text>
          )
        }
        renderItem={({ item }) => (
          <View className="mb-3 gap-3 rounded-2xl bg-grouped-card p-4">
            <View className="flex-row items-center justify-between gap-2">
              {item.status === "open" ? (
                <View className="size-7 items-center justify-center rounded-full bg-primary">
                  <Text className="font-t3-bold text-xs text-primary-foreground">
                    {numbers.get(item.id)}
                  </Text>
                </View>
              ) : (
                <Text className="shrink font-t3-medium text-xs text-foreground-muted">
                  {item.resolvedBy === "agent" ? gt`Resolved by agent` : gt`Resolved`}
                </Text>
              )}
              <Text className="text-xs text-foreground-muted">
                {new Date(item.createdAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </Text>
            </View>
            <ElementPreview tag={item.elementTag} text={item.elementText} />
            <Text selectable textRole="body">
              {item.text}
            </Text>
            {canOperate ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  label={item.status === "open" ? gt`Resolve` : gt`Reopen`}
                  disabled={disabled}
                  onPress={() => toggle(item)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Delete`}
                  disabled={disabled}
                  onPress={() => confirmDelete(item)}
                />
              </View>
            ) : null}
          </View>
        )}
      />
    </Sheet>
  );
}
