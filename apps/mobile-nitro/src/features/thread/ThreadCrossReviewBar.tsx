import { useAtomValue } from "@effect/atom-react";
import { verificationLabel } from "@t3tools/client-runtime/state/threads";
import { crossReviewStatus, latestCrossReviewLoop } from "@t3tools/client-runtime/cross-review";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type CrossReviewLoop, isCrossReviewLoopActive } from "@t3tools/contracts/crossReview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useLocale, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

function alertOnFailure(failureTitle: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    alert(failureTitle, errorDisplayMessage(error, mNow) ?? mNow(msg("Try again.")));
  }
}

/** apps/mobile's ThreadCrossReviewBar: a running cross-review and the answers its pauses wait for. */
export function ThreadCrossReviewBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly canOperateThread: boolean;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.threadRef.environmentId));
  return (
    <>
      {config?.environment.capabilities.verificationGate && (
        <VerificationStatus thread={props.threadRef} />
      )}
      {config?.environment.capabilities.crossReview && <CrossReviewBarRow {...props} />}
    </>
  );
}
function VerificationStatus({ thread }: { thread: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.verificationSubscribeThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId },
    }),
  );
  const job = AsyncResult.getOrElse(result, () => null);
  return job ? (
    <Text fontSize={12} color={theme.muted} numberOfLines={1} iosRenderer="label">
      {verificationLabel(job, m)}
    </Text>
  ) : null;
}

const NO_LOOPS = Atom.make(AsyncResult.initial<ReadonlyArray<CrossReviewLoop>>());

/** The thread's cross-review while it runs, or null. */
export function useActiveCrossReviewLoop(threadRef: ScopedThreadRef, available: boolean) {
  const loopsResult = useAtomValue(
    available
      ? serverEnvironment.crossReviewLoops({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : NO_LOOPS,
  );
  const loop = latestCrossReviewLoop(AsyncResult.getOrElse(loopsResult, () => null));
  return loop !== null && isCrossReviewLoopActive(loop) ? loop : null;
}

function CrossReviewBarRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly canOperateThread: boolean;
}) {
  const { threadRef } = props;
  const theme = useTheme();
  const m = useMessages();
  const locale = useLocale();
  const loop = useActiveCrossReviewLoop(threadRef, true);
  const [busy, setBusy] = useState(false);
  if (loop === null) return null;

  const status = crossReviewStatus(loop, locale, m);
  const round = loop.rounds.at(-1)?.number ?? 1;
  const disabled = busy || !props.canOperateThread;
  const answer = async (action: "send" | "next_round" | "finish") => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.respondToCrossReview,
      { environmentId: threadRef.environmentId, input: { loopId: loop.id, round, action } },
      { reportFailure: false },
    );
    setBusy(false);
    alertOnFailure(mNow(msg("Could not update the cross-review")), result);
  };
  const stop = async () => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.stopCrossReview,
      { environmentId: threadRef.environmentId, input: { loopId: loop.id } },
      { reportFailure: false },
    );
    setBusy(false);
    alertOnFailure(mNow(msg("Could not stop the cross-review")), result);
  };
  const action = (label: string, onPress: () => Promise<void>) => (
    <Button
      key={label}
      label={label}
      tone="text"
      compact
      disabled={disabled}
      onPress={() => void onPress()}
    />
  );

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 4,
        paddingRight: 4,
        paddingBottom: 4,
      }}
    >
      <Icon name="magnifyingglass" size={12} color={theme.muted} />
      <View layout={{ flex: 1, minWidth: 0 }}>
        <Text fontSize={12} color={theme.foreground} numberOfLines={1} iosRenderer="label">
          {status.title}
        </Text>
        {status.detail === null ? null : (
          <Text fontSize={12} color={theme.muted} numberOfLines={1} iosRenderer="label">
            {status.detail}
          </Text>
        )}
      </View>
      {!props.canOperateThread
        ? null
        : loop.phase === "awaiting_send"
          ? [
              action(m(msg("Finish")), () => answer("finish")),
              action(m(msg("Send all")), () => answer("send")),
            ]
          : loop.phase === "awaiting_next_round"
            ? [
                action(m(msg("Finish")), () => answer("finish")),
                action(m(msg("Review again")), () => answer("next_round")),
              ]
            : action(m(msg("Stop")), stop)}
    </View>
  );
}
