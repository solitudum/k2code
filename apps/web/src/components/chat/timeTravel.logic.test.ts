import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { timeTravelTurns } from "./timeTravel.logic";

it("keeps partial history and canvas-only turns, excluding discarded and unfinished runs", () => {
  const completedAt = DateTime.makeUnsafe("2026-01-02T14:00:00Z");
  const userMessageId = MessageId.make("prompt");
  const run = {
    id: RunId.make("second"),
    ordinal: 2,
    status: "completed",
    completedAt,
    userMessageId,
  } as const;
  const checkpoint = {
    runId: run.id,
    checkpointTurnCount: 2,
    completedAt: "2026-01-02T14:00:02.000Z",
    files: [],
    status: "ready",
  } as const;
  const discarded = RunId.make("discarded");
  const first = RunId.make("first");
  const third = RunId.make("third");
  const turns = timeTravelTurns(
    [
      { ...run, id: discarded, status: "rolled_back" },
      run,
      { ...run, id: third, ordinal: 3 },
      { ...run, id: RunId.make("active"), ordinal: 4, status: "running", completedAt: null },
    ],
    [{ id: userMessageId, role: "user", text: "Update the form\nMore detail" }],
    [
      checkpoint,
      { ...checkpoint, runId: first, checkpointTurnCount: 1 },
      { ...checkpoint, runId: discarded },
    ],
  );
  expect(turns.map((turn) => turn.runId)).toEqual([first, run.id, third]);
  expect(turns[1]).toEqual({ runId: run.id, number: 2, completedAt, label: "Update the form" });
  expect(turns[0]?.completedAt).toEqual(DateTime.makeUnsafe(checkpoint.completedAt));
});
