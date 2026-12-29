import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard } from "@t3tools/contracts/design";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { useEnvironmentServerConfig } from "./entities";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

/** The thread's design boards, oldest first, or null while they load or where there are none to load. */
export function useDesignBoards(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<DesignBoard> | null {
  const available =
    useEnvironmentServerConfig(threadRef?.environmentId ?? null)?.environment.capabilities
      .design === true;
  return useEnvironmentQuery(
    threadRef !== null && available
      ? serverEnvironment.designBoards({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  ).data;
}

/** Whether `environmentId` keeps comments pinned to boards; older servers don't. */
export function useCanPinDesignComments(environmentId: EnvironmentId): boolean {
  return (
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.designComments === true
  );
}

export function useDesignComments(environmentId: EnvironmentId, board: DesignBoard) {
  const { threadId, id } = board;
  const available = useCanPinDesignComments(environmentId);
  const query = useMemo(() => {
    const target = { environmentId, input: { threadId } };
    const revision = Atom.map(
      serverEnvironment.designBoards(target),
      (result) =>
        AsyncResult.getOrElse(result, () => []).find((entry) => entry.id === id)?.revision,
    );
    return Atom.make((get) => {
      // An agent can resolve comments as part of writing a new revision.
      get(revision);
      return serverEnvironment.listDesignComments
        .run(get.registry, target)
        .pipe(
          Effect.map(({ comments }) =>
            comments
              .filter((comment) => comment.boardId === id)
              .sort((a, b) => Number(a.status === "resolved") - Number(b.status === "resolved")),
          ),
        );
    });
  }, [environmentId, threadId, id]);
  return useEnvironmentQuery(available ? query : null);
}
