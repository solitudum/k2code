import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export interface TimeTravelTurn {
  readonly runId: RunId;
  readonly number: number;
  readonly completedAt: DateTime.Utc;
  readonly label: string;
}

export function timeTravelTurns(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "completedAt" | "userMessageId">
  >,
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id" | "role" | "text">>,
  checkpoints: ReadonlyArray<
    Pick<
      ThreadCheckpointSummary,
      "runId" | "checkpointTurnCount" | "completedAt" | "files" | "status"
    >
  >,
) {
  const labels = new Map(
    messages
      .filter((message) => message.role === "user")
      .map((message) => [message.id, message.text.slice(0, 120).trim().split("\n", 1)[0]]),
  );
  const turns = new Map<RunId, TimeTravelTurn>();
  // A windowed thread can carry a checkpoint without its run, or a turn without a Git checkpoint.
  for (const checkpoint of checkpoints) {
    if (checkpoint.status === "stale") continue;
    turns.set(checkpoint.runId, {
      runId: checkpoint.runId,
      number: checkpoint.checkpointTurnCount,
      completedAt: DateTime.makeUnsafe(checkpoint.completedAt),
      label: checkpoint.files[0]?.path ?? "",
    });
  }
  for (const run of runs) {
    if (run.status !== "completed") {
      turns.delete(run.id);
      continue;
    }
    const checkpoint = turns.get(run.id);
    const completedAt = run.completedAt ?? checkpoint?.completedAt;
    if (!completedAt) continue;
    turns.set(run.id, {
      runId: run.id,
      number: checkpoint?.number ?? run.ordinal,
      completedAt,
      label: labels.get(run.userMessageId) || checkpoint?.label || "",
    });
  }
  return [...turns.values()].toSorted((left, right) => left.number - right.number);
}
