import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DesignAddCommentInput,
  DesignBoard,
  DesignComment,
  DesignCommentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

/** A thread's pinned comments, refetched whenever a board changes: the agent resolves them that way. */
export function useDesignComments(
  threadRef: ScopedThreadRef,
  boards: ReadonlyArray<DesignBoard>,
  enabled: boolean,
) {
  const gt = useGT();
  const list = useAtomCommand(serverEnvironment.listDesignComments, { reportFailure: false });
  const add = useAtomCommand(serverEnvironment.addDesignComment, { reportFailure: false });
  const setStatus = useAtomCommand(serverEnvironment.setDesignCommentStatus, {
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.removeDesignComment, { reportFailure: false });
  const [comments, setComments] = useState<ReadonlyArray<DesignComment>>([]);
  const request = useRef(0);
  const { environmentId, threadId } = threadRef;

  const report = (title: string, result: Parameters<typeof isAtomCommandInterrupted>[0]) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    });
  };

  const refresh = useEffectEvent(
    async (environment: typeof environmentId, thread: typeof threadId) => {
      const id = ++request.current;
      if (!enabled) return;
      const result = await list({ environmentId: environment, input: { threadId: thread } });
      if (id !== request.current || result._tag !== "Success") return;
      setComments(result.value.comments);
    },
  );

  const revisions = boards.map((board) => `${board.id}:${board.revision}`).join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- comments live on the server
  useEffect(() => {
    void refresh(environmentId, threadId);
  }, [
    environmentId,
    threadId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new board revision means the agent may have resolved some
    revisions,
  ]);

  const replace = (comment: DesignComment) =>
    setComments((current) =>
      current.some((entry) => entry.id === comment.id)
        ? current.map((entry) => (entry.id === comment.id ? comment : entry))
        : [...current, comment],
    );

  const addComment = async (input: Omit<DesignAddCommentInput, "threadId">) => {
    const result = await add({ environmentId, input: { ...input, threadId } });
    if (result._tag === "Success") replace(result.value);
    else report(gt`Comment not pinned`, result);
  };

  const setCommentStatus = async (commentId: DesignCommentId, status: DesignComment["status"]) => {
    const result = await setStatus({ environmentId, input: { threadId, commentId, status } });
    if (result._tag === "Success") replace(result.value);
    else report(gt`Comment not updated`, result);
  };

  const removeComment = async (commentId: DesignCommentId) => {
    const result = await remove({ environmentId, input: { threadId, commentId } });
    if (result._tag === "Success") {
      setComments((current) => current.filter((entry) => entry.id !== commentId));
    } else report(gt`Comment not deleted`, result);
  };

  return { comments: enabled ? comments : [], addComment, setCommentStatus, removeComment };
}

export type DesignComments = ReturnType<typeof useDesignComments>;
