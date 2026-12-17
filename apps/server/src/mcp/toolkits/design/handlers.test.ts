import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { McpSchema } from "effect/ai";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as DesignService from "../../../design/DesignService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as DesignHandlers from "./handlers.ts";
import { DesignToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:design");
const providerInstanceId = ProviderInstanceId.make("codex");

const testLayer = Layer.mergeAll(
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment"),
    requestNamespace: "session",
    thread: { threadId, providerSessionId: "session", providerInstanceId },
    client: undefined,
    capabilities: new Set<McpInvocationContext.McpCapability>(),
    issuedAt: 1,
  }),
  McpToolAccessTestkit.liveThreadsLayer,
  McpProviderSessions.layer,
  DesignService.layer,
).pipe(
  Layer.provide([
    SqlitePersistence.layerMemory,
    Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
    SecureRandom.layerWebCrypto,
  ]),
);

it.effect("removes only the requested boards in the calling thread", () =>
  Effect.gen(function* () {
    const design = yield* DesignService.DesignService;
    const toolkit = yield* DesignToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(DesignHandlers.layer)),
    );
    const input = { threadId, title: "Inbox", width: 390, height: 844, html: "<p>Inbox</p>" };
    const inbox = yield* design.write(input);
    const draft = yield* design.write({ ...input, title: "Draft" });
    const keep = yield* design.write({ ...input, title: "Approved" });
    const other = yield* design.write({ ...input, threadId: ThreadId.make("other") });
    const boardIds = [inbox.id, draft.id];
    const results = yield* toolkit
      .handle("design_remove", { boardIds })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual({ removedBoardIds: boardIds, remainingCount: 1 });
    expect(yield* design.listThread(threadId)).toEqual([keep]);
    expect(yield* design.listThread(other.threadId)).toEqual([other]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("keeps two pending restores of revision 1 separate when a board slug is reused", () =>
  Effect.gen(function* () {
    const design = yield* DesignService.DesignService;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.showsApprovalRequests(providerInstanceId);
    const toolkit = yield* DesignToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(DesignHandlers.layer)),
    );
    const ask = Effect.gen(function* () {
      const board = { threadId, title: "Inbox", width: 390, height: 844, html: "<p>Inbox</p>" };
      const { id: boardId } = yield* design.write(board);
      const target = { threadId, boardId };
      const [source] = yield* design.listRevisions(target);
      yield* design.write({ ...board, boardId, baseRevision: 1, html: "<p>Updated</p>" });
      const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
      yield* toolkit
        .handle("design_edit", {
          boardId,
          baseRevision: 2,
          restoreSnapshotId: source!.snapshotId,
        })
        .pipe(
          Stream.unwrap,
          Stream.runDrain,
          Effect.provideService(McpClientInput.McpClientInput, { sessions, request }),
        );
      const prompt = yield* Ref.get(request);
      const message = prompt?.inputRequests?.["design-restore"]?.params?.message;
      if (typeof message !== "string") return yield* Effect.die("Expected a restore approval");
      return { target, message, snapshotId: source!.snapshotId };
    });

    const first = yield* ask;
    yield* design.removeBoard(first.target);
    const second = yield* ask;
    expect(second.target).toEqual(first.target);
    expect(second.snapshotId).not.toBe(first.snapshotId);
    expect(second.message).toContain(`snapshot ${second.snapshotId}`);
    yield* sessions.answerApprovalRequests(threadId, first.message, true);
    expect((yield* sessions.findApprovalRequest(threadId, first.message))?.approved).toBe(true);
    const pending = yield* sessions.findApprovalRequest(threadId, second.message);
    expect(pending).toBeDefined();
    expect(pending?.approved).toBeUndefined();
  }).pipe(
    Effect.provideService(McpSchema.McpRequestContext, {
      clientId: 1,
      protocolVersion: "2026-07-28",
      clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
    }),
    Effect.provide(testLayer),
  ),
);
