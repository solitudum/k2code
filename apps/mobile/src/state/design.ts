import type { DesignBoard, ScopedThreadRef } from "@t3tools/contracts";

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
