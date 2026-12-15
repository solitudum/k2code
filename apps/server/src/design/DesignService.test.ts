import { describe, expect, it } from "@effect/vitest";
import { DesignBoardId, ThreadId } from "@t3tools/contracts";
import { MIN_BOARD_GAP, rectsCollide } from "@t3tools/shared/designLayout";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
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
  return Layer.merge(storeLayer, serviceLayer);
};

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
    "revises and publishes every board on just this canvas and includes shared parts in downloads",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const input = { threadId, title: "A", html: "<p>A</p>", width: 390, height: 844 };
        const other = yield* design.write({ ...input, threadId: ThreadId.make("other") });
        const a = yield* design.write(input);
        const b = yield* design.write({ threadId, title: "B", copyOf: a.id, width: 800 });
        const events = yield* design
          .subscribeThread({ threadId })
          .pipe(Stream.toQueue({ capacity: "unbounded" }));
        expect(yield* Queue.take(events)).toEqual({ type: "snapshot", boards: [a, b] });

        yield* TestClock.adjust("1 second");
        const css = "p{color:red}";
        const svg = '<symbol id="star"><circle r="2"/></symbol>';
        const updated = yield* design.setShared({ threadId, css, svg });
        expect(updated.map((board) => board.id).toSorted()).toEqual([a.id, b.id]);
        for (const board of updated) {
          expect(board.revision).toBe(2);
          expect(board.updatedAt).not.toBe(board.createdAt);
          expect(yield* Queue.take(events)).toEqual({ type: "upsert", board });
        }
        const canvas = yield* design.describeCanvas(threadId);
        expect(canvas.boards).toEqual(expect.arrayContaining([...updated]));
        expect(canvas.shared).toEqual({ cssChars: css.length, svgChars: svg.length });
        expect(yield* design.readShared(threadId)).toEqual({ css, svg });
        expect((yield* design.read(threadId, a.id)).html).toBe(input.html);
        const source = yield* design.serve(threadId, a.id, "source");
        expect(source?.html).toContain(css);
        expect(source?.html).toContain('<symbol id="star">');
        expect(source?.html).not.toMatch(/data-k2-id|<script/);
        expect(yield* design.listThread(other.threadId)).toEqual([other]);
        expect((yield* design.serve(other.threadId, other.id, "source"))?.html).toBe(input.html);

        yield* design.setShared({ threadId, css: "" });
        expect((yield* design.serve(threadId, a.id, "source"))?.html).toBe(input.html);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "rejects CSS breakouts and active or non-SVG markup before changing shared content",
    () =>
      Effect.gen(function* () {
        const design = yield* DesignService.DesignService;
        const css = "body{margin:0}";
        yield* design.setShared({ threadId, css });
        for (const invalid of [
          { css: "/* </StYle><script> */" },
          { css: "", svg: "<defs><symbol><script>alert(1)</script></symbol></defs>" },
          { css: "", svg: "<symbol><foreignObject/></symbol>" },
          { css: "", svg: '<symbol><path onload="alert(1)"/></symbol>' },
          { css: "", svg: "<defs><div>HTML</div></defs>" },
        ]) {
          expect((yield* Effect.flip(design.setShared({ threadId, ...invalid })))._tag).toBe(
            "DesignError",
          );
        }
        expect(yield* design.readShared(threadId)).toEqual({ css, svg: "" });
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
});
