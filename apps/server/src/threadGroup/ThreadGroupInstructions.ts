import { GroupInstructionsError, SetGroupInstructions, type ThreadGroup } from "@t3tools/contracts";
import { buildGroupInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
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
    readonly resolve: (
      group: ThreadGroup | null | undefined,
    ) => Effect.Effect<{ block: string; digest: string } | undefined, GroupInstructionsError>;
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
  yield* sql`CREATE TABLE IF NOT EXISTS k2_thread_group_instructions (
    group_id TEXT PRIMARY KEY NOT NULL,
    instructions TEXT NOT NULL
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
        Effect.mapError(() => new GroupInstructionsError({ reason: "invalid" })),
      );
      yield* (
        text
          ? sql`INSERT INTO k2_thread_group_instructions (group_id, instructions) VALUES (${groupId}, ${text})
              ON CONFLICT(group_id) DO UPDATE SET instructions = excluded.instructions`
          : sql`DELETE FROM k2_thread_group_instructions WHERE group_id = ${groupId}`
      ).pipe(Effect.mapError(storageError));
      yield* SubscriptionRef.update(changes, (n) => n + 1);
    }),
    resolve: Effect.fn("ThreadGroupInstructions.resolve")(function* (group) {
      if (!group || !(yield* enabled)) return undefined;
      const [row] = yield* sql<{ instructions: string }>`
        SELECT instructions FROM k2_thread_group_instructions WHERE group_id = ${group.id}
      `.pipe(Effect.mapError(storageError));
      if (!row) return undefined;
      const block = buildGroupInstructions(group.name, row.instructions);
      const hash = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(block))
        .pipe(Effect.mapError(storageError));
      return { block, digest: Hex.encode(hash) };
    }),
  });
});

export const layer = Layer.effect(ThreadGroupInstructions, make);
