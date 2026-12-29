import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Groups from "./ThreadGroupInstructions.ts";

const layer = Groups.layer.pipe(
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);

it.effect(
  "withdraws instructions only for threads that received them and restores them on rejoin",
  () =>
    Effect.gen(function* () {
      const groups = yield* Groups.ThreadGroupInstructions;
      const settings = yield* ServerSettings.ServerSettingsService;
      const threadId = ThreadId.make("thread:release");
      const group = { id: "release", name: "Release" };
      yield* groups.set({ groupId: group.id, text: "Always answer in Turkish." });
      const current = yield* groups.resolve({ threadId, group });
      assert.isDefined(current);
      assert.include(current.block, "Always answer in Turkish.");

      const removed = yield* groups.resolve({ threadId, group: null });
      assert.isDefined(removed);
      assert.include(removed.block, "earlier group instructions no longer apply");
      assert.notEqual(removed.digest, current.digest);
      assert.isUndefined(
        yield* groups.resolve({ threadId: ThreadId.make("thread:unrelated"), group: undefined }),
      );
      assert.deepEqual(yield* groups.resolve({ threadId, group }), current);
      yield* settings.updateSettings({ threadGroupsEnabled: false });
      assert.deepEqual(yield* groups.resolve({ threadId, group }), removed);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rejects invalid edits without overwriting stored instructions and deletes on clear",
  () =>
    Effect.gen(function* () {
      const groups = yield* Groups.ThreadGroupInstructions;
      const save = (text: string) => groups.set({ groupId: "release", text });
      const list = groups.list.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      const text = "a".repeat(8000);
      yield* save(text);
      for (const invalid of [text + "x", "a\u0000b"]) {
        assert.equal((yield* save(invalid).pipe(Effect.flip)).reason, "invalid");
      }
      assert.deepEqual(yield* list, { release: text });
      yield* save("  Keep\ntabs\there  ");
      assert.deepEqual(yield* list, { release: "Keep\ntabs\there" });
      yield* save(" \n ");
      assert.deepEqual(yield* list, {});
    }).pipe(Effect.provide(layer)),
);
