// A thread's design canvas: boards of static HTML the agent writes and the user arranges and edits.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DESIGN_BOARD_HTML_MAX_CHARS,
  DESIGN_BOARDS_PER_THREAD,
  DesignAddCommentInput,
  type DesignBoard,
  DesignBoardId,
  type DesignComment,
  type DesignCommentId,
  type DesignEditStyleInput,
  type DesignEditTextInput,
  DesignError,
  type DesignListCommentsResult,
  type DesignListStyleSetsResult,
  type DesignMoveBoardInput,
  type DesignRemoveBoardInput,
  type DesignRemoveBoardsInput,
  type DesignRemoveBoardsResult,
  type DesignRestoreRevisionInput,
  type DesignRevisionOrigin,
  type DesignRemoveCommentInput,
  type DesignSaveStyleSetInput,
  type DesignSaveStyleSetResult,
  type DesignSetCodeSyncInput,
  type DesignSetCodeSyncResult,
  type DesignSetCommentStatusInput,
  type DesignStyleSet,
  DesignStyleSetName,
  type DesignThreadEvent,
  type DesignThreadInput,
} from "@t3tools/contracts/design";
import { MIN_BOARD_GAP, resolveBoardPosition } from "@t3tools/shared/designLayout";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  boardContentSecurityPolicy,
  replaceElementStyle,
  replaceElementText,
  serveBoard,
  sharedDesignProblem,
  type TextEditResult,
} from "./designHtml.ts";
import * as DesignStore from "./DesignStore.ts";

const COMMENTS_PER_BOARD = 200;
const decodeCommentInput = Schema.decodeUnknownEffect(DesignAddCommentInput);

type Change =
  | { readonly type: "upsert"; readonly board: DesignBoard }
  | { readonly type: "remove"; readonly threadId: ThreadId; readonly boardId: DesignBoardId };

type Author = Pick<DesignRevisionOrigin, "author" | "turn">;

export interface DesignWriteInput {
  readonly turn?: number | undefined;
  readonly threadId: ThreadId;
  readonly boardId?: DesignBoardId | undefined;
  readonly title: string;
  readonly html?: string | undefined;
  readonly styleSet?: DesignStyleSetName | undefined;
  readonly copyOf?: DesignBoardId | undefined;
  readonly edits?: DesignEditInput["edits"] | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly baseRevision?: number | undefined;
  readonly resolveComments?: ReadonlyArray<DesignCommentId> | undefined;
}

export interface DesignEditInput {
  readonly turn?: number | undefined;
  readonly threadId: ThreadId;
  readonly boardId: DesignBoardId;
  readonly baseRevision: number;
  readonly resolveComments?: ReadonlyArray<DesignCommentId> | undefined;
  readonly edits: ReadonlyArray<{ readonly oldText: string; readonly newText: string }>;
}

export interface ServedBoard {
  readonly html: string;
  readonly contentSecurityPolicy: string;
}

export const DESIGN_CODE_SYNC_NOTE =
  "Code sync is on for this thread: whenever you change a shared style set, update the project's matching design tokens in the same turn; whenever you change the project's design tokens, update the shared style set to match.";

export const styleSetSummary = ({ name, revision, css, svg, boardIds }: DesignStyleSet) => ({
  name,
  revision,
  cssChars: css.length,
  svgChars: svg.length,
  boardIds,
});

export interface DesignServiceShape {
  readonly listThread: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<DesignBoard>, DesignError>;
  readonly boardsAt: DesignStore.DesignStore["Service"]["boardsAt"];
  readonly listRevisions: DesignStore.DesignStore["Service"]["listRevisions"];
  readonly restoreRevision: (
    input: DesignRestoreRevisionInput,
    author?: Author,
  ) => Effect.Effect<DesignBoard, DesignError>;
  readonly subscribeThread: (
    input: DesignThreadInput,
  ) => Stream.Stream<DesignThreadEvent, DesignError>;
  readonly read: (
    threadId: ThreadId,
    boardId: DesignBoardId,
  ) => Effect.Effect<DesignStore.StoredBoard, DesignError>;
  readonly describeCanvas: (threadId: ThreadId) => Effect.Effect<
    {
      readonly boards: ReadonlyArray<DesignBoard>;
      readonly sets: ReadonlyArray<ReturnType<typeof styleSetSummary>>;
      readonly comments: ReadonlyArray<DesignStore.OpenComment>;
      readonly codeSyncNote?: string;
    },
    DesignError
  >;
  readonly readStyleSet: (
    threadId: ThreadId,
    name: DesignStyleSetName,
  ) => Effect.Effect<
    {
      readonly css: string;
      readonly svg: string;
      readonly revision: number;
      readonly codeSyncNote?: string;
    },
    DesignError
  >;
  readonly listStyleSets: (
    input: DesignThreadInput,
  ) => Effect.Effect<DesignListStyleSetsResult, DesignError>;
  readonly saveStyleSet: (
    input: DesignSaveStyleSetInput,
    author?: Author,
  ) => Effect.Effect<DesignSaveStyleSetResult, DesignError>;
  readonly getCodeSync: (threadId: ThreadId) => Effect.Effect<boolean, DesignError>;
  readonly setCodeSync: (
    input: DesignSetCodeSyncInput,
  ) => Effect.Effect<DesignSetCodeSyncResult, DesignError>;
  readonly listComments: (
    input: DesignThreadInput,
  ) => Effect.Effect<DesignListCommentsResult, DesignError>;
  readonly addComment: (input: DesignAddCommentInput) => Effect.Effect<DesignComment, DesignError>;
  readonly setCommentStatus: (
    input: DesignSetCommentStatusInput,
  ) => Effect.Effect<DesignComment, DesignError>;
  readonly removeComment: (input: DesignRemoveCommentInput) => Effect.Effect<void, DesignError>;
  /** Creates or copies a board, or replaces one at `baseRevision`. */
  readonly write: (input: DesignWriteInput) => Effect.Effect<DesignBoard, DesignError>;
  /** Replaces snippets of a board's HTML, each found exactly once, at `baseRevision`. */
  readonly edit: (input: DesignEditInput) => Effect.Effect<DesignBoard, DesignError>;
  readonly editText: (input: DesignEditTextInput) => Effect.Effect<DesignBoard, DesignError>;
  readonly editStyle: (input: DesignEditStyleInput) => Effect.Effect<DesignBoard, DesignError>;
  readonly moveBoard: (input: DesignMoveBoardInput) => Effect.Effect<DesignBoard, DesignError>;
  readonly removeBoard: (input: DesignRemoveBoardInput) => Effect.Effect<void, DesignError>;
  readonly removeBoards: (
    input: DesignRemoveBoardsInput,
  ) => Effect.Effect<DesignRemoveBoardsResult, DesignError>;
  /** The canvas copy with the bridge, or a standalone download. */
  readonly serve: (
    threadId: ThreadId,
    boardId: DesignBoardId,
    as: "frame" | "source",
    snapshotId?: number,
  ) => Effect.Effect<ServedBoard | null, DesignError>;
}

export class DesignService extends Context.Service<DesignService, DesignServiceShape>()(
  "t3/design/DesignService",
) {}

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "board";

const freeBoardId = (title: string, boards: ReadonlyArray<DesignBoard>) => {
  const taken = new Set<string>(boards.map((board) => board.id));
  const base = slugOf(title);
  for (let suffix = 1; ; suffix++) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    if (!taken.has(candidate)) return DesignBoardId.make(candidate);
  }
};

const rightOf = (boards: ReadonlyArray<DesignBoard>) =>
  boards.length === 0
    ? { x: 0, y: 0 }
    : {
        x: Math.max(...boards.map((board) => board.x + board.width)) + MIN_BOARD_GAP,
        y: Math.min(...boards.map((board) => board.y)),
      };

const staleRevision = (board: DesignBoard, baseRevision: number | undefined) =>
  new DesignError({
    problem:
      baseRevision === undefined
        ? `Board "${board.id}" already exists at revision ${board.revision}. Pass baseRevision to replace it, or omit boardId to add a new board.`
        : `Board "${board.id}" is at revision ${board.revision}, not ${baseRevision}; the user may have edited it. Read it again with design_read, then retry.`,
  });

const isStyleSetName = Schema.is(DesignStyleSetName);

const missingStyleSet = (name: DesignStyleSetName) =>
  new DesignError({
    problem: `This thread has no style set "${name}". Create it with design_shared first.`,
  });

const checkSize = (html: string) =>
  html.length > DESIGN_BOARD_HTML_MAX_CHARS
    ? Effect.fail(
        new DesignError({
          problem: `A board's HTML is limited to ${DESIGN_BOARD_HTML_MAX_CHARS} characters.`,
        }),
      )
    : Effect.void;

const applyEdits = Effect.fn("DesignService.applyEdits")(function* (
  html: string,
  edits: DesignEditInput["edits"],
) {
  let next = html;
  for (const [index, { oldText, newText }] of edits.entries()) {
    const at = oldText === "" ? -1 : next.indexOf(oldText);
    if (at === -1 || next.indexOf(oldText, at + 1) !== -1) {
      return yield* new DesignError({
        problem: `Edit ${index + 1}: oldText must appear exactly once in the board's HTML; it appears ${at === -1 ? "nowhere" : "more than once"}. No edit was applied.`,
      });
    }
    next = next.slice(0, at) + newText + next.slice(at + oldText.length);
  }
  return next;
});

const make = Effect.gen(function* () {
  const store = yield* DesignStore.DesignStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<Change>();
  const writes = yield* Semaphore.make(1);

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const load = Effect.fn("DesignService.load")(function* (
    threadId: ThreadId,
    boardId: DesignBoardId,
  ) {
    const stored = yield* store.get(threadId, boardId);
    if (stored === null) {
      return yield* new DesignError({ problem: `This thread has no board "${boardId}".` });
    }
    return stored;
  });

  const save = Effect.fn("DesignService.save")(function* (
    stored: DesignStore.BoardChange,
    resolveComments?: ReadonlyArray<DesignCommentId>,
  ) {
    yield* store.put(stored, resolveComments);
    yield* PubSub.publish(changes, { type: "upsert", board: stored.board });
    return stored.board;
  });

  const revise = Effect.fn("DesignService.revise")(function* (
    input:
      | DesignEditInput
      | DesignEditTextInput
      | DesignEditStyleInput
      | DesignRestoreRevisionInput,
    change: (
      stored: DesignStore.StoredBoard,
    ) => Effect.Effect<DesignStore.BoardChange, DesignError>,
  ) {
    const stored = yield* load(input.threadId, input.boardId);
    const expected = "baseRevision" in input ? input.baseRevision : input.revision;
    if (stored.board.revision !== expected) {
      return yield* "edits" in input
        ? staleRevision(stored.board, expected)
        : new DesignError({ problem: "The board changed before your edit was saved." });
    }
    const next = yield* change(stored);
    yield* checkSize(next.html);
    return yield* save(
      {
        ...next,
        board: { ...next.board, revision: expected + 1, updatedAt: yield* nowIso },
      },
      "resolveComments" in input ? input.resolveComments : undefined,
    );
  }, writes.withPermits(1));

  const restoreRevision: DesignServiceShape["restoreRevision"] = Effect.fn(
    "DesignService.restoreRevision",
  )(function* (input, author = { author: "user" }) {
    const { threadId, boardId, snapshotId } = input;
    return yield* revise(input, ({ board }) =>
      Effect.gen(function* () {
        const snapshot = yield* store.getSnapshot(threadId, boardId, snapshotId);
        if (!snapshot) {
          return yield* new DesignError({
            reason: "snapshot-unavailable",
            problem: "This design snapshot is no longer available.",
          });
        }
        const { title, width, height, revision, styleSet } = snapshot.board;
        if (revision >= board.revision) {
          return yield* new DesignError({
            problem: "Choose an earlier board revision to restore.",
          });
        }
        const useEarlierSet =
          styleSet !== undefined &&
          styleSet !== board.styleSet &&
          (yield* store.styleSetRevision(threadId, styleSet)) !== undefined;
        const others = (yield* store.listThread(threadId)).filter((other) => other.id !== boardId);
        const position = resolveBoardPosition(
          { x: board.x, y: board.y, width, height },
          others,
          MIN_BOARD_GAP,
        );
        return {
          board: {
            ...board,
            title,
            width,
            height,
            ...position,
            ...(useEarlierSet ? { styleSet } : {}),
          },
          html: snapshot.html,
          origin: { ...author, action: "restore" as const, restoredFrom: revision },
        };
      }),
    );
  });

  const listThread: DesignServiceShape["listThread"] = (threadId) => store.listThread(threadId);

  const setsWithBoards = Effect.fn("DesignService.setsWithBoards")(function* (
    threadId: ThreadId,
    boards: ReadonlyArray<DesignBoard>,
  ) {
    const sets = yield* store.listStyleSets(threadId);
    return sets.map((set) => ({
      ...set,
      boardIds: boards.filter((board) => board.styleSet === set.name).map((board) => board.id),
    }));
  });

  const describeCanvas = Effect.fn("DesignService.describeCanvas")(function* (threadId: ThreadId) {
    const boards = yield* store.listThread(threadId);
    const sets = yield* setsWithBoards(threadId, boards);
    const comments = yield* store.listOpenComments(threadId);
    const codeSync = yield* store.getCodeSync(threadId);
    return {
      boards,
      sets: sets.map(styleSetSummary),
      comments,
      ...(codeSync ? { codeSyncNote: DESIGN_CODE_SYNC_NOTE } : {}),
    };
  });

  const listStyleSets: DesignServiceShape["listStyleSets"] = Effect.fn(
    "DesignService.listStyleSets",
  )(function* ({ threadId }) {
    const boards = yield* store.listThread(threadId);
    const sets = yield* setsWithBoards(threadId, boards);
    const codeSync = yield* store.getCodeSync(threadId);
    return { sets, codeSync };
  });

  const readStyleSet: DesignServiceShape["readStyleSet"] = Effect.fn("DesignService.readStyleSet")(
    function* (threadId, name) {
      const set = yield* store.getStyleSet(threadId, name);
      if (!set) return yield* missingStyleSet(name);
      const codeSync = yield* store.getCodeSync(threadId);
      return {
        css: set.css,
        svg: set.svg,
        revision: set.revision,
        ...(codeSync ? { codeSyncNote: DESIGN_CODE_SYNC_NOTE } : {}),
      };
    },
  );

  const getCodeSync: DesignServiceShape["getCodeSync"] = Effect.fn("DesignService.getCodeSync")(
    function* (threadId) {
      return yield* store.getCodeSync(threadId);
    },
  );

  const setCodeSync: DesignServiceShape["setCodeSync"] = Effect.fn("DesignService.setCodeSync")(
    function* ({ threadId, enabled }) {
      return { enabled: yield* store.setCodeSync(threadId, enabled, yield* nowIso) };
    },
    writes.withPermits(1),
  );

  const saveStyleSet: DesignServiceShape["saveStyleSet"] = Effect.fn("DesignService.saveStyleSet")(
    function* ({ threadId, name, css, svg, baseRevision }, author = { author: "user" }) {
      if (!isStyleSetName(name)) {
        return yield* new DesignError({
          problem:
            "Use 1–40 lowercase letters, digits or hyphens for a style set name, starting with a letter or digit.",
        });
      }
      if (css.length > DESIGN_BOARD_HTML_MAX_CHARS || svg.length > DESIGN_BOARD_HTML_MAX_CHARS) {
        return yield* new DesignError({
          problem: `Shared CSS and SVG are each limited to ${DESIGN_BOARD_HTML_MAX_CHARS} characters.`,
        });
      }
      const problem = sharedDesignProblem({ css, svg });
      if (problem) return yield* new DesignError({ problem });
      const previous = yield* store.getStyleSet(threadId, name);
      const current = previous?.revision;
      if (current !== baseRevision) {
        if (current === undefined) return yield* missingStyleSet(name);
        return yield* new DesignError({
          problem:
            baseRevision === undefined
              ? `Style set "${name}" already exists at revision ${current}. Pass baseRevision to replace it, or use a new name.`
              : `Style set "${name}" is at revision ${current}, not ${baseRevision}. Read it again with design_read, then retry.`,
        });
      }
      if (previous?.css === css && previous.svg === svg) {
        const boards = (yield* store.listThread(threadId)).filter(
          (board) => board.styleSet === name,
        );
        return { set: { ...previous, boardIds: boards.map((board) => board.id) }, boards };
      }
      const set = { name, css, svg, revision: (current ?? 0) + 1, updatedAt: yield* nowIso };
      const boards = yield* store.saveStyleSet(threadId, set, { ...author, action: "shared" });
      for (const board of boards) yield* PubSub.publish(changes, { type: "upsert", board });
      return {
        set: { ...set, boardIds: boards.map((board) => board.id) },
        boards,
        codeSync: yield* store.getCodeSync(threadId),
      };
    },
    writes.withPermits(1),
  );

  const listComments: DesignServiceShape["listComments"] = Effect.fn("DesignService.listComments")(
    function* ({ threadId }) {
      return { comments: yield* store.listComments(threadId) };
    },
  );

  const addComment: DesignServiceShape["addComment"] = Effect.fn("DesignService.addComment")(
    function* (input) {
      const fields = yield* decodeCommentInput(input).pipe(
        Effect.tapError((cause) =>
          Effect.logDebug("Rejected invalid design comment input", { cause }),
        ),
        Effect.mapError(
          () =>
            new DesignError({
              problem: "Invalid design comment. Check its anchor, element and text.",
            }),
        ),
      );
      const count = yield* store.commentCount(fields.threadId, fields.boardId);
      if (count === undefined) {
        return yield* new DesignError({ problem: `This thread has no board "${fields.boardId}".` });
      }
      if (count >= COMMENTS_PER_BOARD) {
        return yield* new DesignError({
          problem: `A board holds at most ${COMMENTS_PER_BOARD} comments. Remove a comment before adding another.`,
        });
      }
      const now = yield* nowIso;
      const comment: DesignComment = {
        ...fields,
        id: yield* random.uuidV4(),
        status: "open",
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
        resolvedBy: null,
      };
      yield* store.addComment(comment);
      return comment;
    },
    writes.withPermits(1),
  );

  const setCommentStatus: DesignServiceShape["setCommentStatus"] = Effect.fn(
    "DesignService.setCommentStatus",
  )(function* (input) {
    return yield* store.setCommentStatus(input, yield* nowIso);
  }, writes.withPermits(1));

  const removeComment: DesignServiceShape["removeComment"] = Effect.fn(
    "DesignService.removeComment",
  )(function* (input) {
    yield* store.removeComment(input);
  }, writes.withPermits(1));

  const subscribeThread: DesignServiceShape["subscribeThread"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the read, so a change in between still arrives.
        const subscription = yield* PubSub.subscribe(changes);
        const boards = yield* store.listThread(input.threadId);
        return Stream.concat(
          Stream.make({ type: "snapshot", boards } as const),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((change) =>
              change.type === "upsert"
                ? change.board.threadId === input.threadId
                : change.threadId === input.threadId,
            ),
            Stream.map((change): DesignThreadEvent =>
              change.type === "upsert"
                ? { type: "upsert", board: change.board }
                : { type: "remove", boardId: change.boardId },
            ),
          ),
        );
      }),
    );

  const write: DesignServiceShape["write"] = Effect.fn("DesignService.write")(function* (input) {
    const { threadId, copyOf, boardId } = input;
    let { html, width, height, styleSet } = input;
    if (copyOf !== undefined) {
      if (html !== undefined || boardId !== undefined) {
        return yield* new DesignError({
          problem: "copyOf creates a new board. Omit html and boardId.",
        });
      }
      const original = yield* load(threadId, copyOf);
      html = yield* applyEdits(original.html, input.edits ?? []);
      width ??= original.board.width;
      height ??= original.board.height;
      styleSet ??= original.board.styleSet;
    } else if (input.edits !== undefined) {
      return yield* new DesignError({
        problem: "Use edits with copyOf, or design_edit to change a board.",
      });
    }
    if (html === undefined) {
      return yield* new DesignError({ problem: "Provide html or copyOf." });
    }
    if (width === undefined || height === undefined) {
      return yield* new DesignError({ problem: "Provide width and height with html." });
    }
    yield* checkSize(html);

    const boards = yield* store.listThread(threadId);
    const existing =
      boardId === undefined ? undefined : boards.find((board) => board.id === boardId);
    if (existing && input.baseRevision !== existing.revision) {
      return yield* staleRevision(existing, input.baseRevision);
    }
    styleSet ??= existing?.styleSet;
    if (!existing && boards.length >= DESIGN_BOARDS_PER_THREAD) {
      return yield* new DesignError({
        problem: `This canvas is full (${DESIGN_BOARDS_PER_THREAD} boards), so replace a board or use design_remove for boards the user asked to remove.`,
      });
    }
    if (
      styleSet !== undefined &&
      (yield* store.styleSetRevision(threadId, styleSet)) === undefined
    ) {
      return yield* missingStyleSet(styleSet);
    }
    const place = existing ?? rightOf(boards);
    const position = resolveBoardPosition(
      { x: input.x ?? place.x, y: input.y ?? place.y, width, height },
      existing ? boards.filter((board) => board.id !== existing.id) : boards,
      MIN_BOARD_GAP,
    );
    const now = yield* nowIso;
    return yield* save(
      {
        board: {
          id: boardId ?? freeBoardId(input.title, boards),
          threadId,
          title: input.title,
          ...(styleSet === undefined ? {} : { styleSet }),
          x: position.x,
          y: position.y,
          width,
          height,
          revision: (existing?.revision ?? 0) + 1,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        },
        html,
        origin: { author: "agent", action: "write", turn: input.turn },
      },
      input.resolveComments,
    );
  }, writes.withPermits(1));

  const edit: DesignServiceShape["edit"] = Effect.fn("DesignService.edit")(function* (input) {
    return yield* revise(input, ({ board, html }) =>
      applyEdits(html, input.edits).pipe(
        Effect.map((source) => ({
          board,
          html: source,
          origin: { author: "agent" as const, action: "edit" as const, turn: input.turn },
        })),
      ),
    );
  });

  const editElement = (
    input: DesignEditTextInput | DesignEditStyleInput,
    replace: (html: string) => TextEditResult,
  ) =>
    revise(input, ({ board, html }) => {
      const result = replace(html);
      if (!result.ok) return Effect.fail(new DesignError({ problem: result.problem }));
      const origin: DesignRevisionOrigin = {
        author: "user",
        action: "text" in input ? "text" : "style",
      };
      return Effect.succeed({ board, html: result.source, origin });
    });

  const editText: DesignServiceShape["editText"] = Effect.fn("DesignService.editText")(
    function* (input) {
      return yield* editElement(input, (html) =>
        replaceElementText(html, input.elementId, input.text),
      );
    },
  );

  const editStyle: DesignServiceShape["editStyle"] = Effect.fn("DesignService.editStyle")(
    function* (input) {
      return yield* editElement(input, (html) =>
        replaceElementStyle(html, input.elementId, input.changes),
      );
    },
  );

  const moveBoard: DesignServiceShape["moveBoard"] = Effect.fn("DesignService.moveBoard")(
    function* (input) {
      return yield* writes.withPermits(1)(
        Effect.gen(function* () {
          const stored = yield* load(input.threadId, input.boardId);
          const others = (yield* store.listThread(input.threadId)).filter(
            (board) => board.id !== stored.board.id,
          );
          const position = resolveBoardPosition(
            {
              x: input.x,
              y: input.y,
              width: stored.board.width,
              height: stored.board.height,
            },
            others,
            MIN_BOARD_GAP,
          );
          return yield* save({
            ...stored,
            board: { ...stored.board, x: position.x, y: position.y, updatedAt: yield* nowIso },
          });
        }),
      );
    },
  );

  const removeBoard: DesignServiceShape["removeBoard"] = Effect.fn("DesignService.removeBoard")(
    function* (input) {
      yield* store.removeBoards(input.threadId, [input.boardId]);
      yield* PubSub.publish(changes, { type: "remove", ...input });
    },
    writes.withPermits(1),
  );

  const removeBoards: DesignServiceShape["removeBoards"] = Effect.fn("DesignService.removeBoards")(
    function* ({ threadId, boardIds }) {
      const removedBoardIds = [...new Set(boardIds)];
      const existing = new Set((yield* store.listThread(threadId)).map((board) => board.id));
      const missing = removedBoardIds.filter((id) => !existing.has(id));
      if (missing.length > 0) {
        return yield* new DesignError({
          problem: `No boards were removed. Could not find ${missing.join(", ")} on this canvas.`,
        });
      }
      yield* store.removeBoards(threadId, removedBoardIds);
      for (const boardId of removedBoardIds) {
        yield* PubSub.publish(changes, { type: "remove", threadId, boardId });
      }
      return { removedBoardIds, remainingCount: existing.size - removedBoardIds.length };
    },
    writes.withPermits(1),
  );

  const serve: DesignServiceShape["serve"] = Effect.fn("DesignService.serve")(
    function* (threadId, boardId, as, snapshotId) {
      const stored = yield* store.getForServe(threadId, boardId, snapshotId);
      if (stored === null) return null;
      const frame =
        as === "frame"
          ? {
              revision: stored.revision,
              nonce: Buffer.from(yield* random.randomBytes(16)).toString("base64"),
            }
          : null;
      return {
        html: serveBoard(stored.html, frame, stored),
        contentSecurityPolicy: boardContentSecurityPolicy(frame?.nonce ?? null),
      };
    },
  );

  // A deleted thread's content is purged and never restored, so its canvas goes with it.
  yield* Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
    event.type === "thread.deleted"
      ? writes
          .withPermits(1)(store.removeThread(event.threadId))
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not delete a deleted thread's design boards", { cause }),
            ),
          )
      : Effect.void,
  ).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Design cleanup stream failed", { cause })),
    Effect.forkScoped,
  );

  return DesignService.of({
    listThread,
    boardsAt: store.boardsAt,
    listRevisions: store.listRevisions,
    restoreRevision,
    subscribeThread,
    read: load,
    describeCanvas,
    readStyleSet,
    listStyleSets,
    saveStyleSet,
    getCodeSync,
    setCodeSync,
    listComments,
    addComment,
    setCommentStatus,
    removeComment,
    write,
    edit,
    editText,
    editStyle,
    moveBoard,
    removeBoard,
    removeBoards,
    serve,
  });
});

export const layer = Layer.effect(DesignService, make).pipe(Layer.provide(DesignStore.layer));
