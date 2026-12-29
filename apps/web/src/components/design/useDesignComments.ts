import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DesignAddCommentInput,
  DesignBoard,
  DesignComment,
  DesignCommentId,
} from "@t3tools/contracts/design";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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

  const load = async (environment: typeof environmentId, thread: typeof threadId) => {
    const id = ++request.current;
    const result = await list({ environmentId: environment, input: { threadId: thread } });
    if (id !== request.current || result._tag !== "Success") return;
    setComments(result.value.comments);
  };
  const refresh = useEffectEvent(load);
  // A list that started before a change came back must not undo it.
  const applyChange = (
    update: (current: ReadonlyArray<DesignComment>) => ReadonlyArray<DesignComment>,
  ) => {
    request.current++;
    setComments(update);
  };

  const revisions = boards.map((board) => `${board.id}:${board.revision}`).join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- comments live on the server
  useEffect(() => {
    if (enabled) void refresh(environmentId, threadId);
  }, [
    environmentId,
    threadId,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new board revision means the agent may have resolved some
    revisions,
  ]);

  const replace = (comment: DesignComment) =>
    applyChange((current) =>
      current.some((entry) => entry.id === comment.id)
        ? current.map((entry) => (entry.id === comment.id ? comment : entry))
        : [...current, comment],
    );

  const addComment = async (input: Omit<DesignAddCommentInput, "threadId">) => {
    const result = await add({ environmentId, input: { ...input, threadId } });
    if (result._tag === "Success") replace(result.value);
    else report(gt`Comment not pinned`, result);
    return result._tag === "Success";
  };

  const setCommentStatus = async (commentId: DesignCommentId, status: DesignComment["status"]) => {
    const result = await setStatus({ environmentId, input: { threadId, commentId, status } });
    if (result._tag === "Success") replace(result.value);
    else report(gt`Comment not updated`, result);
  };

  const removeComment = async (commentId: DesignCommentId) => {
    const result = await remove({ environmentId, input: { threadId, commentId } });
    if (result._tag === "Success") {
      applyChange((current) => current.filter((entry) => entry.id !== commentId));
    } else report(gt`Comment not deleted`, result);
  };

  /** The server's list as it is now, or null when it can't be read. */
  const latest = async () => {
    if (!enabled) return null;
    const id = ++request.current;
    const result = await list({ environmentId, input: { threadId } });
    if (result._tag !== "Success") {
      report(gt`Comments unavailable`, result);
      return null;
    }
    if (id === request.current) setComments(result.value.comments);
    return result.value.comments;
  };

  return {
    comments: enabled ? comments : [],
    reload: () => {
      if (enabled) void load(environmentId, threadId);
    },
    latest,
    addComment,
    setCommentStatus,
    removeComment,
  };
}

export type DesignComments = ReturnType<typeof useDesignComments>;
