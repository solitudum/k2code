import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DesignBoardId } from "@t3tools/contracts/design";
import { MIN_BOARD_GAP, rectsCollide } from "@t3tools/shared/designLayout";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DesignService from "./DesignService.ts";
import * as DesignStore from "./DesignStore.ts";

const threadId = ThreadId.make("thread:design-layout");

const makeTestLayer = () => {
  const sqlite = SqlitePersistence.layerMemory;
  const storeLayer = DesignStore.layer.pipe(Layer.provide(sqlite));
  const serviceLayer = DesignService.layer.pipe(
    Layer.provide(sqlite),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents: Stream.empty,
      }),
    ),
    Layer.provide(SecureRandom.layerWebCrypto),
  );
  return Layer.mergeAll(storeLayer, serviceLayer, sqlite);
};

describe("Design history", () => {
  const input = { threadId, title: "Inbox", html: "<p>Unread</p>", width: 390, height: 844 };
  const style = { threadId, name: "mail", css: "p{color:red}", svg: '<symbol id="star"></symbol>' };

  it.effect(
    "captures layouts, edits and the exact style revision, with metadata only on the wire",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const before = yield* DateTime.now;
        yield* TestClock.adjust("1 second");
        yield* design.saveStyleSet(style);
        const board = yield* design.write({ ...input, styleSet: style.name });
        const first = yield* DateTime.now;
        const target = { threadId, boardId: board.id };
        yield* TestClock.adjust("1 second");
        const moved = yield* design.moveBoard({ ...target, x: 45, y: 30 });
        const between = yield* DateTime.now;
        yield* TestClock.adjust("1 second");
        const edited = yield* design.editText({
          ...target,
          revision: board.revision,
          elementId: "0",
          text: "Read",
        });
        const resized = yield* design.write({
          ...input,
          ...target,
          title: "Mail",
          width: 800,
          baseRevision: edited.revision,
          html: "<p>Read</p>",
        });
        const restyled = yield* design.saveStyleSet({
          ...style,
          baseRevision: 1,
          css: "p{color:blue}",
          svg: "",
        });
        expect(yield* design.boardsAt({ threadId, at: before })).toEqual([]);
        const [snapshot] = yield* design.boardsAt({ threadId, at: first });
        expect(snapshot).toEqual({ ...board, snapshotId: expect.any(Number) });
        const [layout] = yield* design.boardsAt({ threadId, at: between });
        expect(layout).toEqual({ ...moved, snapshotId: expect.any(Number) });
        expect(layout!.snapshotId).not.toBe(snapshot!.snapshotId);
        const [latest] = yield* design.boardsAt({ threadId, at: yield* DateTime.now });
        expect(latest).toEqual({ ...restyled.boards[0], snapshotId: expect.any(Number) });
        expect(latest).toMatchObject({ title: resized.title, width: 800, x: 45, y: 30 });
        const frame = yield* design.serve(threadId, board.id, "frame", snapshot!.snapshotId);
        expect(frame?.html).toContain("Unread");
        expect(frame?.html).toContain(style.css);
        expect(frame?.html).toContain('id="star"');
        const nonce = frame?.html.match(/<script nonce="([^"]+)"/)?.[1];
        expect(nonce).toBeTruthy();
        expect(frame?.contentSecurityPolicy).toContain(`script-src 'nonce-${nonce}'`);
        const latestSource = yield* design.serve(threadId, board.id, "source", latest!.snapshotId);
        expect(latestSource?.html).toContain("p{color:blue}");
        expect(latestSource?.html).toContain("<p>Read</p>");
        expect(latestSource?.html).not.toContain("<script");
        expect(
          yield* design.serve(ThreadId.make("other"), board.id, "frame", snapshot!.snapshotId),
        ).toBeNull();
        const copy = yield* design.write({ threadId, title: "Copy", copyOf: board.id });
        expect(yield* design.serve(threadId, copy.id, "frame", snapshot!.snapshotId)).toBeNull();
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "keeps 50 snapshots per board with their sources and styles, flagging trimmed history",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const sql = yield* SqlClient.SqlClient;
        yield* design.saveStyleSet(style);
        const board = yield* design.write({ ...input, styleSet: style.name });
        const other = yield* design.write({ ...input, title: "Unstyled" });
        const switched = yield* design.write({ threadId, title: "Work", copyOf: board.id });
        const first = yield* DateTime.now;
        const [old] = yield* design.boardsAt({ threadId, at: first });
        yield* TestClock.adjust("1 second");
        yield* design.saveStyleSet({ ...style, name: "new" });
        yield* design.write({ ...input, boardId: switched.id, baseRevision: 1, styleSet: "new" });
        const second = yield* DateTime.now;
        for (let revision = 1; revision <= 50; revision++) {
          yield* design.saveStyleSet({
            ...style,
            baseRevision: revision,
            css: `p{width:${revision}px}`,
          });
          yield* TestClock.adjust("1 second");
        }
        yield* design.saveStyleSet({ ...style, baseRevision: 51, css: "p{width:50px}" });
        yield* design.moveBoard({ threadId, boardId: board.id, x: board.x, y: board.y });
        yield* design.write({ ...input, boardId: board.id, baseRevision: 51 });
        expect(yield* design.serve(threadId, board.id, "frame", old!.snapshotId)).toBeNull();
        const [kept, , changed] = yield* design.boardsAt({ threadId, at: second });
        expect(changed).toMatchObject({ id: switched.id, styleSet: "new" });
        expect(kept).toMatchObject({ id: board.id, revision: 3 });
        const revisions = yield* design.listRevisions({ threadId, boardId: board.id });
        expect(revisions).toHaveLength(50);
        expect(revisions[0]?.revision).toBe(52);
        expect(revisions.at(-1)?.revision).toBe(3);
        const earlier = yield* design.boardsAt({ threadId, at: first });
        expect(earlier).toEqual([
          { ...kept, historyTrimmed: true },
          { ...other, snapshotId: expect.any(Number) },
          { ...switched, snapshotId: expect.any(Number) },
        ]);
        expect(
          (yield* design.serve(threadId, switched.id, "source", earlier[2]!.snapshotId))?.html,
        ).toContain(style.css);
        expect(
          (yield* design.serve(threadId, board.id, "source", kept!.snapshotId))?.html,
        ).toContain("p{width:2px}");
        expect(
          yield* sql`SELECT name, count(*) AS n FROM k2_design_style_revisions
          GROUP BY name ORDER BY name`,
        ).toEqual([
          { name: "mail", n: 50 },
          { name: "new", n: 1 },
        ]);
        expect(yield* sql`SELECT count(*) AS n FROM k2_design_board_sources`).toEqual([{ n: 3 }]);
        yield* TestClock.setTime(DateTime.toEpochMillis(first));
        const moved = yield* design.moveBoard({ threadId, boardId: board.id, x: -50, y: 0 });
        expect((yield* design.boardsAt({ threadId, at: first }))[0]).toEqual({
          ...moved,
          snapshotId: expect.any(Number),
        });
        expect(
          yield* sql`SELECT 1 FROM k2_design_style_revisions
          WHERE name = 'mail' AND revision = 3`,
        ).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "restores a board with live shared styles without changing its siblings or overwriting a later edit",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        yield* design.saveStyleSet(style);
        const first = yield* design.write({ ...input, styleSet: style.name, turn: 7 });
        const target = { threadId, boardId: first.id };
        const other = yield* design.write({ threadId, title: "Other", copyOf: first.id });
        yield* TestClock.adjust("1 second");
        yield* design.moveBoard({ ...target, x: -500, y: 100 });
        yield* design.write({
          ...input,
          ...target,
          baseRevision: 1,
          width: 320,
          title: "Sent",
          html: "<p>Sent</p>",
        });
        yield* design.saveStyleSet(
          { ...style, baseRevision: 1, css: "p{color:blue}", svg: "" },
          { author: "agent", turn: 8 },
        );
        const history = yield* design.listRevisions(target);
        expect(history.map(({ revision }) => revision)).toEqual([3, 2, 1]);
        expect(history[0]?.origin).toEqual({ author: "agent", turn: 8, action: "shared" });
        expect(history[0]?.sharedStylesChanged).toBeUndefined();
        expect(history[2]).toMatchObject({
          sharedStylesChanged: true,
          updatedAt: first.updatedAt,
          origin: { author: "agent", turn: 7, action: "write" },
        });
        expect(JSON.stringify(history)).not.toMatch(/<p>|color:|<symbol/);
        const snapshotId = history[2]!.snapshotId;
        yield* Effect.flip(
          design.restoreRevision({ threadId, boardId: other.id, baseRevision: 2, snapshotId }),
        );
        yield* design.editText({ ...target, revision: 3, elementId: "0", text: "Draft" });
        yield* Effect.flip(design.restoreRevision({ ...target, baseRevision: 3, snapshotId }));
        const [replaced] = yield* design.listRevisions(target);
        expect(replaced?.origin).toEqual({ author: "user", action: "text" });
        const events = yield* design
          .subscribeThread({ threadId })
          .pipe(Stream.toQueue({ capacity: "unbounded" }));
        yield* Queue.take(events);
        const restored = yield* design.restoreRevision({ ...target, baseRevision: 4, snapshotId });
        expect(restored).toMatchObject({
          revision: 5,
          width: 390,
          title: "Inbox",
          x: -500,
          y: 100,
        });
        expect(yield* Queue.take(events)).toEqual({ type: "upsert", board: restored });
        const source = (yield* design.serve(threadId, first.id, "source"))!.html;
        expect(source).toContain(input.html);
        expect(restored.styleSet).toBe(style.name);
        expect(source).toContain("color:blue");
        expect(source).not.toContain('id="star"');
        expect((yield* design.listStyleSets({ threadId })).sets).toHaveLength(1);
        expect((yield* design.serve(threadId, other.id, "source"))?.html).toContain("color:blue");
        expect((yield* design.listRevisions(target))[0]?.origin).toEqual({
          author: "user",
          action: "restore",
          restoredFrom: 1,
        });
        const undone = yield* design.restoreRevision({
          ...target,
          baseRevision: 5,
          snapshotId: replaced!.snapshotId,
        });
        expect(undone).toMatchObject({ revision: 6, styleSet: "mail", width: 320, title: "Sent" });
        expect((yield* design.read(threadId, first.id)).html).toBe("<p>Draft</p>");
        const next = yield* design.saveStyleSet({ ...style, baseRevision: 2 });
        expect(next.set.boardIds).toContain(first.id);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("restores the earlier style reference only while that set exists", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const sql = yield* SqlClient.SqlClient;
      yield* design.saveStyleSet(style);
      yield* design.saveStyleSet({ ...style, name: "other" });
      const { id: boardId } = yield* design.write({ ...input, styleSet: style.name });
      const target = { threadId, boardId };
      const [first] = yield* design.listRevisions(target);
      const snapshotId = first!.snapshotId;
      yield* design.write({ ...input, boardId, baseRevision: 1, styleSet: "other" });
      const restored = yield* design.restoreRevision({ ...target, baseRevision: 2, snapshotId });
      expect(restored.styleSet).toBe(style.name);
      yield* design.write({ ...input, boardId, baseRevision: 3, styleSet: "other" });
      yield* sql`DELETE FROM k2_design_style_sets WHERE thread_id = ${threadId} AND name = ${style.name}`;
      const fallback = yield* design.restoreRevision({ ...target, baseRevision: 4, snapshotId });
      expect(fallback.styleSet).toBe("other");
      expect((yield* design.listStyleSets({ threadId })).sets.map((set) => set.name)).toEqual([
        "other",
      ]);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("reports a trimmed snapshot even when the same revision can still be restored", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const { id: boardId } = yield* design.write(input);
      const target = { threadId, boardId };
      yield* design.moveBoard({ ...target, x: 1, y: 0 });
      yield* design.write({ ...input, boardId, baseRevision: 1, html: "<p>Read</p>" });
      const [head, old] = yield* design.listRevisions(target);
      for (let x = 2; x <= 49; x++) yield* design.moveBoard({ ...target, x, y: 0 });
      const restore = (snapshotId: number) =>
        design.restoreRevision({ ...target, baseRevision: 2, snapshotId });
      expect(yield* Effect.flip(restore(old!.snapshotId))).toMatchObject({
        reason: "snapshot-unavailable",
      });
      const [current, surviving] = yield* design.listRevisions(target);
      expect(current?.snapshotId).toBe(head!.snapshotId);
      expect(surviving?.revision).toBe(old!.revision);
      expect((yield* restore(surviving!.snapshotId)).revision).toBe(3);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "purges a board's snapshots on deletion, even after slug reuse, and all history with its thread",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const store = yield* DesignStore.DesignStore;
        const sql = yield* SqlClient.SqlClient;
        yield* design.saveStyleSet(style);
        const board = yield* design.write({ ...input, styleSet: style.name });
        const at = yield* DateTime.now;
        const [old] = yield* design.boardsAt({ threadId, at });
        yield* TestClock.adjust("1 second");
        yield* design.removeBoard({ threadId, boardId: board.id });
        expect(yield* design.boardsAt({ threadId, at: yield* DateTime.now })).toEqual([]);
        expect(yield* sql`SELECT 1 FROM k2_design_board_revisions`).toEqual([]);
        expect(yield* sql`SELECT 1 FROM k2_design_board_sources`).toEqual([]);
        yield* TestClock.adjust("1 second");
        const replacement = yield* design.write({ ...input, html: "<p>Recreated</p>" });
        expect(replacement.id).toBe(board.id);
        expect(yield* design.boardsAt({ threadId, at })).toEqual([]);
        expect(yield* design.serve(threadId, board.id, "frame", old!.snapshotId)).toBeNull();
        yield* store.removeThread(threadId);
        expect(yield* sql`SELECT 1 FROM k2_design_board_revisions`).toEqual([]);
        expect(yield* sql`SELECT 1 FROM k2_design_board_sources`).toEqual([]);
        expect(yield* sql`SELECT 1 FROM k2_design_style_revisions`).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("DesignService edits", () => {
  it.effect(
    "refuses a stale style edit after the text changes and accepts it at the new revision",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const board = yield* design.write({
          threadId,
          title: "Heading",
          html: "<h1>Old</h1>",
          width: 400,
          height: 300,
        });
        const target = { threadId, boardId: board.id, revision: board.revision, elementId: "0" };
        const updated = yield* design.editText({ ...target, text: "New" });
        const changes = [{ property: "font-style", value: "italic" }] as const;

        const stale = yield* Effect.flip(design.editStyle({ ...target, changes }));
        expect(stale.problem).toBe("The board changed before your edit was saved.");

        const styled = yield* design.editStyle({ ...target, revision: updated.revision, changes });
        expect(styled.revision).toBe(updated.revision + 1);
        expect((yield* design.read(threadId, board.id)).html).toBe(
          '<h1 style="font-style: italic">New</h1>',
        );
      }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("DesignService comments", () => {
  const input = { threadId, title: "Inbox", html: "<p>New</p>", width: 390, height: 844 };
  const pin = {
    threadId,
    anchor: { x: 20, y: 10 },
    elementId: "0",
    elementTag: "p",
    elementText: "New",
    text: "  Show unread messages  ",
  };

  it.effect(
    "resolves only the edited board's pins in the same transaction as a successful edit",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const a = yield* design.write(input);
        const b = yield* design.write({ threadId, title: "Sent", copyOf: a.id });
        const events = yield* design
          .subscribeThread({ threadId })
          .pipe(Stream.toQueue({ capacity: "unbounded" }));
        expect((yield* Queue.take(events)).type).toBe("snapshot");
        const first = yield* design.addComment({ ...pin, boardId: a.id });
        const second = yield* design.addComment({ ...pin, boardId: b.id });
        expect(first.text).toBe("Show unread messages");
        const edit = {
          threadId,
          boardId: a.id,
          baseRevision: a.revision,
          edits: [{ oldText: "New", newText: "Unread" }],
          resolveComments: [first.id],
        };
        const refused = yield* Effect.flip(
          design.edit({ ...edit, resolveComments: [first.id, second.id] }),
        );
        expect(refused.problem).toContain("must belong to this board");
        expect(yield* design.read(threadId, a.id)).toEqual({ board: a, html: input.html });
        expect((yield* design.listComments({ threadId })).comments).toEqual([first, second]);

        yield* TestClock.adjust("1 second");
        const edited = yield* design.edit(edit);
        expect(yield* Queue.take(events)).toEqual({ type: "upsert", board: edited });
        expect((yield* design.describeCanvas(threadId)).comments).toEqual([
          {
            id: second.id,
            boardId: b.id,
            elementId: "0",
            elementTag: "p",
            elementText: pin.elementText,
            text: second.text,
          },
        ]);
        const [resolved] = (yield* design.listComments({ threadId })).comments;
        expect(resolved).toEqual({
          ...first,
          status: "resolved",
          resolvedBy: "agent",
          resolvedAt: edited.updatedAt,
          updatedAt: edited.updatedAt,
        });
        const target = { threadId, commentId: first.id };
        const reopened = yield* design.setCommentStatus({ ...target, status: "open" });
        expect(reopened).toMatchObject({ status: "open", resolvedAt: null, resolvedBy: null });
        yield* Effect.flip(design.edit(edit));
        expect((yield* design.listComments({ threadId })).comments[0]).toEqual(reopened);
        const replaced = yield* design.write({
          ...input,
          boardId: a.id,
          baseRevision: edited.revision,
          resolveComments: [first.id],
        });
        expect(yield* Queue.take(events)).toEqual({ type: "upsert", board: replaced });
        expect((yield* design.listComments({ threadId })).comments[0]?.resolvedBy).toBe("agent");
        const userResolved = yield* design.setCommentStatus({
          threadId,
          commentId: second.id,
          status: "resolved",
        });
        expect(userResolved).toMatchObject({
          status: "resolved",
          resolvedBy: "user",
          resolvedAt: userResolved.updatedAt,
        });
        expect((yield* design.describeCanvas(threadId)).comments).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("clears boards, history and pins together but keeps styles and code sync", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const sql = yield* SqlClient.SqlClient;
      const style = { threadId, name: "mail", css: "p{color:red}", svg: "" };
      yield* design.saveStyleSet(style);
      yield* design.setCodeSync({ threadId, enabled: true });
      const a = yield* design.write({ ...input, styleSet: style.name });
      const b = yield* design.write({ threadId, title: "Sent", copyOf: a.id });
      const comment = yield* design.addComment({ ...pin, boardId: a.id });
      yield* design.addComment({ ...pin, boardId: b.id });
      const events = yield* design
        .subscribeThread({ threadId })
        .pipe(Stream.toQueue({ capacity: "unbounded" }));
      expect((yield* Queue.take(events)).type).toBe("snapshot");

      const missing = [DesignBoardId.make("old"), DesignBoardId.make("gone")];
      const refused = yield* Effect.flip(
        design.removeBoards({ threadId, boardIds: [a.id, ...missing] }),
      );
      for (const id of missing) expect(refused.problem).toContain(id);
      expect(yield* design.listThread(threadId)).toEqual([a, b]);
      expect((yield* design.listComments({ threadId })).comments).toContainEqual(comment);

      yield* sql`CREATE TRIGGER refuse_delete BEFORE DELETE ON k2_design_boards
        BEGIN SELECT RAISE(ABORT, 'blocked'); END`;
      yield* Effect.flip(design.removeBoards({ threadId, boardIds: [a.id, b.id] }));
      yield* sql`DROP TRIGGER refuse_delete`;
      expect(yield* design.listRevisions({ threadId, boardId: a.id })).toHaveLength(1);
      expect(yield* design.listRevisions({ threadId, boardId: b.id })).toHaveLength(1);

      const result = yield* design.removeBoards({ threadId, boardIds: [a.id, a.id, b.id] });
      expect(result).toEqual({ removedBoardIds: [a.id, b.id], remainingCount: 0 });
      for (const boardId of [a.id, b.id]) {
        expect(yield* Queue.take(events)).toEqual({ type: "remove", boardId });
      }
      expect(yield* design.listThread(threadId)).toEqual([]);
      expect(yield* sql`SELECT 1 FROM k2_design_board_revisions`).toEqual([]);
      expect(yield* sql`SELECT 1 FROM k2_design_board_sources`).toEqual([]);
      expect(yield* sql`SELECT 1 FROM k2_design_comments`).toEqual([]);
      expect((yield* design.listStyleSets({ threadId })).sets).toMatchObject([
        { name: style.name, css: style.css, boardIds: [] },
      ]);
      expect(yield* design.getCodeSync(threadId)).toBe(true);
      const replacement = yield* design.write(input);
      expect(replacement.id).toBe(a.id);
      expect(yield* Queue.take(events)).toEqual({ type: "upsert", board: replacement });
      expect((yield* design.listComments({ threadId })).comments).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("limits pins per board and deletes them with their board or thread", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const store = yield* DesignStore.DesignStore;
      const board = yield* design.write(input);
      const other = yield* design.write({ ...input, threadId: ThreadId.make("other") });
      const target = {
        ...pin,
        boardId: board.id,
        elementId: null,
        elementTag: null,
        elementText: "",
      };
      const comment = yield* design.addComment({ ...target, threadId: other.threadId });
      yield* Effect.flip(
        design.setCommentStatus({ threadId, commentId: comment.id, status: "resolved" }),
      );
      yield* design.removeComment({ threadId, commentId: comment.id });
      const first = yield* design.addComment(target);
      for (let i = 1; i < 200; i++) yield* design.addComment(target);
      expect((yield* Effect.flip(design.addComment(target))).problem).toContain("200 comments");
      yield* design.removeComment({ threadId, commentId: first.id });
      yield* design.addComment(target);
      yield* design.removeBoard({ threadId, boardId: board.id });
      expect((yield* design.listComments({ threadId })).comments).toEqual([]);
      yield* Effect.flip(design.addComment(target));
      expect((yield* design.listComments({ threadId: other.threadId })).comments).toEqual([
        comment,
      ]);
      yield* store.removeThread(other.threadId);
      expect((yield* design.listComments({ threadId: other.threadId })).comments).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer())),
  );
});

describe("DesignService", () => {
  it.effect("copies the latest board with ordered edits and leaves the original untouched", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const html = '<main data-theme="light"><p>Draft</p></main>';
      const original = yield* design.write({
        threadId,
        title: "Inbox",
        html,
        width: 390,
        height: 844,
      });
      yield* design.editText({
        threadId,
        boardId: original.id,
        revision: 1,
        elementId: "1",
        text: "Inbox",
      });
      const copy = yield* design.write({
        threadId,
        title: "Inbox",
        copyOf: original.id,
        edits: [
          { oldText: "light", newText: "dark" },
          { oldText: 'data-theme="dark"', newText: 'data-theme="dark" lang="en"' },
        ],
      });
      expect(copy.id).not.toBe(original.id);
      expect(copy).toMatchObject({
        width: 390,
        height: 844,
        x: 390 + MIN_BOARD_GAP,
        y: 0,
        revision: 1,
      });
      expect((yield* design.read(threadId, copy.id)).html).toBe(
        '<main data-theme="dark" lang="en"><p>Inbox</p></main>',
      );
      expect((yield* design.read(threadId, original.id)).html).toBe(html.replace("Draft", "Inbox"));
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("refuses ambiguous writes and failed copy edits without changing the canvas", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const input = { threadId, title: "Inbox", width: 390, height: 844 };
      const html = "<p>New</p><p>New</p>";
      const board = yield* design.write({ ...input, html });
      const copyOf = board.id;
      for (const invalid of [
        input,
        { threadId, title: "Missing size", html },
        { ...input, html, styleSet: "missing" },
        { ...input, copyOf, html },
        { ...input, copyOf, boardId: board.id, baseRevision: board.revision },
        { ...input, copyOf, edits: [{ oldText: "New", newText: "Read" }] },
        { ...input, copyOf: DesignBoardId.make("missing") },
      ]) {
        expect((yield* Effect.flip(design.write(invalid)))._tag).toBe("DesignError");
      }
      expect(yield* design.listThread(threadId)).toEqual([board]);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "upgrades legacy boards and backfills identical replacements missing from history",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE k2_design_boards (
        thread_id TEXT, board_id TEXT, title TEXT, x INTEGER, y INTEGER, width INTEGER,
        height INTEGER, revision INTEGER, html TEXT, created_at TEXT, updated_at TEXT,
        PRIMARY KEY (thread_id, board_id)
      )`;
        const now = "2026-01-01T00:00:00.000Z";
        yield* sql`INSERT INTO k2_design_boards VALUES
        (${threadId}, 'old', 'Old', 0, 0, 400, 300, 3, '<p>Old</p>', ${now}, ${now})`;
        const boardId = DesignBoardId.make("old");
        const stored = yield* DesignStore.DesignStore.use((store) =>
          Effect.gen(function* () {
            const [snapshot] = yield* store.boardsAt({ threadId, at: DateTime.makeUnsafe(now) });
            const live = yield* store.getForServe(threadId, boardId);
            expect(yield* store.getForServe(threadId, boardId, snapshot!.snapshotId)).toEqual(live);
            return live;
          }),
        ).pipe(Effect.provide(DesignStore.layer));
        expect(stored).toEqual({ html: "<p>Old</p>", revision: 3, css: "", svg: "" });
        yield* sql`DROP TRIGGER k2_design_board_changed`;
        yield* sql`DROP TRIGGER k2_design_board_created`;
        yield* sql`ALTER TABLE k2_design_board_revisions DROP COLUMN origin`;
        yield* sql`UPDATE k2_design_boards SET revision = 4`;
        const revisions = yield* DesignStore.DesignStore.use((store) =>
          store.listRevisions({ threadId, boardId }),
        ).pipe(Effect.provide(DesignStore.layer));
        expect(revisions.map(({ revision, origin }) => [revision, origin])).toEqual([
          [4, null],
          [3, null],
        ]);
        yield* sql`UPDATE k2_design_boards SET x = 42`;
        expect(yield* sql`SELECT x FROM k2_design_board_revisions ORDER BY snapshot_id`).toEqual([
          { x: 0 },
          { x: 0 },
          { x: 42 },
        ]);
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("repairs a downgraded history trigger once even with origin already installed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { id: boardId } = yield* DesignService.DesignService.use((design) =>
        design.write({ threadId, title: "Old", html: "<p>Old</p>", width: 400, height: 300 }),
      ).pipe(Effect.provide(DesignService.layer));
      yield* sql`DROP TRIGGER k2_design_board_changed`;
      yield* sql`CREATE TRIGGER k2_design_board_changed AFTER UPDATE OF html ON k2_design_boards
        WHEN OLD.html != NEW.html BEGIN SELECT 1; END`;
      yield* sql`UPDATE k2_design_boards SET revision = 2, html = html`;
      const reload = DesignStore.DesignStore.use((store) =>
        store.listRevisions({ threadId, boardId }),
      ).pipe(Effect.provide(DesignStore.layer));
      const repaired = yield* reload;
      expect(repaired.map((row) => row.revision)).toEqual([2, 1]);
      expect(yield* reload).toEqual(repaired);
      yield* sql`UPDATE k2_design_boards SET revision = 3, html = html`;
      expect(
        yield* sql`SELECT revision FROM k2_design_board_revisions ORDER BY snapshot_id`,
      ).toEqual([{ revision: 1 }, { revision: 2 }, { revision: 3 }]);
    }).pipe(
      Effect.provide([
        SqlitePersistence.layerMemory,
        Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
        SecureRandom.layerWebCrypto,
      ]),
    ),
  );

  it.effect("keeps a replaced board's style set unless the write names another", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      for (const name of ["ledger", "landing"]) {
        yield* design.saveStyleSet({ threadId, name, css: "", svg: "" });
      }
      const input = { threadId, title: "A", html: "<p>A</p>", width: 390, height: 844 };
      const board = yield* design.write({ ...input, styleSet: "ledger" });
      const replaced = yield* design.write({ ...input, boardId: board.id, baseRevision: 1 });
      expect(replaced.styleSet).toBe("ledger");
      const moved = yield* design.write({
        ...input,
        boardId: board.id,
        baseRevision: 2,
        styleSet: "landing",
      });
      expect(moved.styleSet).toBe("landing");
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("revises and publishes only boards using the changed set, including copies", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const name = "music";
      const initial = { threadId, name, css: "", svg: "" };
      const created = yield* design.saveStyleSet(initial);
      expect(created.set).toMatchObject({ name, revision: 1, boardIds: [] });
      yield* design.saveStyleSet({ ...initial, name: "mail", css: "body{margin:0}" });
      const input = { threadId, title: "A", html: "<p>A</p>", width: 390, height: 844 };
      const otherId = ThreadId.make("other");
      yield* design.saveStyleSet({ ...initial, threadId: otherId });
      const other = yield* design.write({ ...input, threadId: otherId, styleSet: name });
      const a = yield* design.write({ ...input, styleSet: name });
      const b = yield* design.write({ threadId, title: "B", copyOf: a.id, width: 800 });
      const c = yield* design.write({ threadId, title: "C", copyOf: a.id, styleSet: "mail" });
      const plain = yield* design.write({ ...input, title: "D" });
      const events = yield* design
        .subscribeThread({ threadId })
        .pipe(Stream.toQueue({ capacity: "unbounded" }));
      expect(yield* Queue.take(events)).toEqual({ type: "snapshot", boards: [a, b, c, plain] });

      yield* TestClock.adjust("1 second");
      const css = "p{color:red}";
      const svg = '<symbol id="star"><circle r="2"/></symbol>';
      const { set, boards: updated } = yield* design.saveStyleSet({
        threadId,
        name,
        css,
        svg,
        baseRevision: 1,
      });
      expect(set.revision).toBe(2);
      expect((yield* design.listStyleSets({ threadId })).sets).toContainEqual(set);
      expect(updated.map((board) => board.id).toSorted()).toEqual([a.id, b.id]);
      for (const board of updated) {
        expect(board.revision).toBe(2);
        expect(board.updatedAt).not.toBe(board.createdAt);
        expect(yield* Queue.take(events)).toEqual({ type: "upsert", board });
      }
      for (const baseRevision of [undefined, 1]) {
        const error = yield* Effect.flip(design.saveStyleSet({ ...initial, baseRevision }));
        expect(error.problem).toContain("revision 2");
      }
      const canvas = yield* design.describeCanvas(threadId);
      expect(canvas.boards).toEqual(expect.arrayContaining([...updated, c, plain]));
      expect(canvas.sets).toEqual([
        { name: "mail", revision: 1, cssChars: 14, svgChars: 0, boardIds: [c.id] },
        { name, revision: 2, cssChars: css.length, svgChars: svg.length, boardIds: [a.id, b.id] },
      ]);
      expect(yield* design.readStyleSet(threadId, name)).toEqual({ css, svg, revision: 2 });
      expect((yield* design.read(threadId, a.id)).html).toBe(input.html);
      const source = yield* design.serve(threadId, a.id, "source");
      expect(source?.html).toContain(css);
      expect(source?.html).toContain('<symbol id="star">');
      expect(source?.html).not.toMatch(/data-k2-id|<script/);
      expect((yield* design.serve(threadId, b.id, "frame"))?.html).toContain(css);
      expect((yield* design.serve(threadId, c.id, "source"))?.html).toContain("body{margin:0}");
      expect((yield* design.serve(threadId, plain.id, "source"))?.html).toBe(input.html);
      expect(yield* design.listThread(other.threadId)).toEqual([other]);
      expect((yield* design.serve(other.threadId, other.id, "source"))?.html).toBe(input.html);

      yield* design.saveStyleSet({ ...initial, baseRevision: 2 });
      expect((yield* design.serve(threadId, a.id, "source"))?.html).toBe(input.html);
      const store = yield* DesignStore.DesignStore;
      yield* store.removeThread(threadId);
      expect((yield* design.describeCanvas(threadId)).sets).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "rejects CSS breakouts and active or non-SVG markup before changing shared content",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const css = "body{margin:0}";
        const set = { threadId, name: "theme", css, svg: "" };
        yield* design.saveStyleSet(set);
        for (const invalid of [
          { css: "/* </StYle><script> */" },
          { css: "", svg: "<defs><symbol><script>alert(1)</script></symbol></defs>" },
          { css: "", svg: "<symbol><foreignObject/></symbol>" },
          { css: "", svg: '<symbol><path onload="alert(1)"/></symbol>' },
          { css: "", svg: "<defs><div>HTML</div></defs>" },
        ]) {
          expect(
            (yield* Effect.flip(design.saveStyleSet({ ...set, baseRevision: 1, ...invalid })))._tag,
          ).toBe("DesignError");
        }
        expect(yield* design.readStyleSet(threadId, set.name)).toEqual({
          css,
          svg: "",
          revision: 1,
        });
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("keeps auto-placement at MIN_BOARD_GAP and relocates explicit overlapping writes", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const first = yield* design.write({
        threadId,
        title: "First",
        html: "<p>1</p>",
        width: 400,
        height: 300,
      });
      const autoPlaced = yield* design.write({
        threadId,
        title: "Auto",
        html: "<p>2</p>",
        width: 400,
        height: 300,
      });
      expect(autoPlaced.x).toBe(first.x + first.width + MIN_BOARD_GAP);
      expect(autoPlaced.y).toBe(first.y);

      const colliding = yield* design.write({
        threadId,
        title: "Explicit",
        html: "<p>3</p>",
        width: 400,
        height: 300,
        x: first.x + 100,
        y: first.y,
      });
      expect(rectsCollide(colliding, first, MIN_BOARD_GAP)).toBe(false);
      expect(rectsCollide(colliding, autoPlaced, MIN_BOARD_GAP)).toBe(false);

      const all = yield* design.listThread(threadId);
      const storedFirst = all.find((board) => board.id === first.id)!;
      const storedAuto = all.find((board) => board.id === autoPlaced.id)!;
      expect({ x: storedFirst.x, y: storedFirst.y }).toEqual({ x: first.x, y: first.y });
      expect({ x: storedAuto.x, y: storedAuto.y }).toEqual({ x: autoPlaced.x, y: autoPlaced.y });
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("relocates only the replaced board when its size grows into a neighbor", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const left = yield* design.write({
        threadId,
        title: "Left",
        html: "<p>L</p>",
        width: 400,
        height: 300,
        x: 0,
        y: 0,
      });
      const right = yield* design.write({
        threadId,
        title: "Right",
        html: "<p>R</p>",
        width: 400,
        height: 300,
        x: 400 + MIN_BOARD_GAP,
        y: 0,
      });

      const grown = yield* design.write({
        threadId,
        boardId: left.id,
        baseRevision: left.revision,
        title: "Left grown",
        html: "<p>L2</p>",
        width: 600,
        height: 300,
      });

      expect(rectsCollide(grown, right, MIN_BOARD_GAP)).toBe(false);
      const all = yield* design.listThread(threadId);
      const storedRight = all.find((board) => board.id === right.id)!;
      expect({ x: storedRight.x, y: storedRight.y }).toEqual({ x: right.x, y: right.y });
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("resolves overlapping moveBoard requests without moving other boards", () =>
    Effect.gen(function* () {
      const design = yield* DesignService.DesignService;
      const a = yield* design.write({
        threadId,
        title: "A",
        html: "<p>A</p>",
        width: 400,
        height: 300,
        x: 0,
        y: 0,
      });
      const b = yield* design.write({
        threadId,
        title: "B",
        html: "<p>B</p>",
        width: 400,
        height: 300,
        x: 600,
        y: 0,
      });

      const moved = yield* design.moveBoard({
        threadId,
        boardId: b.id,
        x: 350,
        y: 0,
      });

      expect({ x: moved.x, y: moved.y }).toEqual({ x: 400 + MIN_BOARD_GAP, y: 0 });
      const all = yield* design.listThread(threadId);
      const storedA = all.find((board) => board.id === a.id)!;
      expect({ x: storedA.x, y: storedA.y }).toEqual({ x: 0, y: 0 });
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect("does not rewrite legacy overlapping boards on read", () =>
    Effect.gen(function* () {
      const store = yield* DesignStore.DesignStore;
      const design = yield* DesignService.DesignService;
      const now = "2026-01-01T00:00:00.000Z";
      yield* store.put({
        board: {
          id: DesignBoardId.make("legacy-a"),
          threadId,
          title: "Legacy A",
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        html: "<p>A</p>",
      });
      yield* store.put({
        board: {
          id: DesignBoardId.make("legacy-b"),
          threadId,
          title: "Legacy B",
          x: 20,
          y: 20,
          width: 400,
          height: 300,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        html: "<p>B</p>",
      });

      const listed = yield* design.listThread(threadId);
      expect(listed.map((board) => ({ id: board.id, x: board.x, y: board.y }))).toEqual([
        { id: "legacy-a", x: 0, y: 0 },
        { id: "legacy-b", x: 20, y: 20 },
      ]);
      const read = yield* design.read(threadId, DesignBoardId.make("legacy-b"));
      expect({ x: read.board.x, y: read.board.y }).toEqual({ x: 20, y: 20 });
    }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "defaults code sync off, persists it per thread, includes its note only when on, and deletes it with the thread",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const store = yield* DesignStore.DesignStore;
        const otherId = ThreadId.make("thread:design-code-sync-other");
        const saveBrand = (css: string, baseRevision?: number) =>
          design.saveStyleSet({ threadId, name: "brand", css, svg: "", baseRevision });
        expect((yield* saveBrand(":root{--brand:#2563eb}")).codeSync).toBe(false);

        expect(yield* design.getCodeSync(threadId)).toBe(false);
        expect((yield* design.listStyleSets({ threadId })).codeSync).toBe(false);
        expect("codeSyncNote" in (yield* design.describeCanvas(threadId))).toBe(false);
        expect("codeSyncNote" in (yield* design.readStyleSet(threadId, "brand"))).toBe(false);

        expect(yield* design.setCodeSync({ threadId, enabled: true })).toEqual({ enabled: true });
        expect(yield* design.getCodeSync(threadId)).toBe(true);
        expect((yield* design.listStyleSets({ threadId })).codeSync).toBe(true);
        expect((yield* design.describeCanvas(threadId)).codeSyncNote).toBe(
          DesignService.DESIGN_CODE_SYNC_NOTE,
        );
        expect((yield* design.readStyleSet(threadId, "brand")).codeSyncNote).toBe(
          DesignService.DESIGN_CODE_SYNC_NOTE,
        );
        expect((yield* saveBrand(":root{--brand:#16a34a}", 1)).codeSync).toBe(true);

        expect(yield* design.getCodeSync(otherId)).toBe(false);
        expect("codeSyncNote" in (yield* design.describeCanvas(otherId))).toBe(false);

        expect(yield* design.setCodeSync({ threadId, enabled: false })).toEqual({ enabled: false });
        expect(yield* design.getCodeSync(threadId)).toBe(false);
        expect("codeSyncNote" in (yield* design.describeCanvas(threadId))).toBe(false);
        expect("codeSyncNote" in (yield* design.readStyleSet(threadId, "brand"))).toBe(false);

        yield* design.setCodeSync({ threadId, enabled: true });
        yield* store.removeThread(threadId);
        expect(yield* design.getCodeSync(threadId)).toBe(false);
        expect("codeSyncNote" in (yield* design.describeCanvas(threadId))).toBe(false);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});
