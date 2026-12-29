import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  GroupInstructionsError,
  SetGroupInstructions,
} from "@t3tools/contracts/threadGroupInstructions";
import {
  buildGroupInstructions,
  CLEARED_GROUP_INSTRUCTIONS,
} from "@t3tools/provider-core/server/runtimeInstructions";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerSettings from "../serverSettings.ts";

export class ThreadGroupInstructions extends Context.Service<
  ThreadGroupInstructions,
  {
    readonly list: Stream.Stream<Readonly<Record<string, string>>, GroupInstructionsError>;
    readonly set: (input: SetGroupInstructions) => Effect.Effect<void, GroupInstructionsError>;
    readonly resolve: (input: {
      readonly threadId: ThreadId;
      readonly group: ThreadGroup | null | undefined;
    }) => Effect.Effect<{ block: string; digest: string } | undefined, GroupInstructionsError>;
  }
>()("t3/threadGroup/ThreadGroupInstructions") {}

const decode = Schema.decodeUnknownEffect(SetGroupInstructions);
const storageError = (cause: unknown) => new GroupInstructionsError({ reason: "storage", cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const enabled = settings.getSettings.pipe(
    Effect.map((s) => s.threadGroupsEnabled),
    Effect.mapError(storageError),
  );
  const digest = yield* Digest.Digest;
  const withDigest = Effect.fn("ThreadGroupInstructions.withDigest")(function* (block: string) {
    return {
      block,
      digest: yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(block)),
    };
  });
  const cleared = yield* withDigest(CLEARED_GROUP_INSTRUCTIONS);
  yield* sql`CREATE TABLE IF NOT EXISTS k2_thread_group_instructions (
    group_id TEXT PRIMARY KEY NOT NULL,
    instructions TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS k2_thread_group_instruction_threads (
    thread_id TEXT PRIMARY KEY NOT NULL
  )`;
  const changes = yield* SubscriptionRef.make(0);
  const read = Effect.fn("ThreadGroupInstructions.list")(function* () {
    const rows = yield* sql<{ group_id: string; instructions: string }>`
      SELECT group_id, instructions FROM k2_thread_group_instructions
    `;
    return Object.fromEntries(rows.map((row) => [row.group_id, row.instructions]));
  }, Effect.mapError(storageError));

  return ThreadGroupInstructions.of({
    list: SubscriptionRef.changes(changes).pipe(Stream.mapEffect(read)),
    set: Effect.fn("ThreadGroupInstructions.set")(function* (input) {
      if (!(yield* enabled)) return yield* new GroupInstructionsError({ reason: "disabled" });
      const { groupId, text } = yield* decode(input).pipe(
        Effect.mapError((cause) => new GroupInstructionsError({ reason: "invalid", cause })),
      );
      yield* (
        text
          ? sql`INSERT INTO k2_thread_group_instructions (group_id, instructions) VALUES (${groupId}, ${text})
              ON CONFLICT(group_id) DO UPDATE SET instructions = excluded.instructions`
          : sql`DELETE FROM k2_thread_group_instructions WHERE group_id = ${groupId}`
      ).pipe(Effect.mapError(storageError));
      yield* SubscriptionRef.update(changes, (n) => n + 1);
    }),
    resolve: Effect.fn("ThreadGroupInstructions.resolve")(function* ({ threadId, group }) {
      if (group && (yield* enabled)) {
        const [row] = yield* sql<{ instructions: string }>`
          SELECT instructions FROM k2_thread_group_instructions WHERE group_id = ${group.id}
        `.pipe(Effect.mapError(storageError));
        if (row) {
          yield* sql`INSERT INTO k2_thread_group_instruction_threads (thread_id) VALUES (${threadId})
            ON CONFLICT(thread_id) DO NOTHING`.pipe(Effect.mapError(storageError));
          return yield* withDigest(buildGroupInstructions(group.name, row.instructions));
        }
      }
      const [recorded] = yield* sql`
        SELECT 1 FROM k2_thread_group_instruction_threads WHERE thread_id = ${threadId}
      `.pipe(Effect.mapError(storageError));
      return recorded ? cleared : undefined;
    }),
  });
});

export const layer = Layer.effect(ThreadGroupInstructions, make);
