import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  StandardsBinding,
  StandardsError,
  StandardsProfile,
  StandardsProposal,
} from "@t3tools/contracts/standards";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as Stream from "effect/Stream";

const Catalog = Schema.Struct({
  profiles: Schema.Array(StandardsProfile),
  defaultProfileId: Schema.NullOr(Schema.String),
});
export type Catalog = typeof Catalog.Type;
export function selectedProfile(catalog: Catalog, binding: StandardsBinding) {
  const id = binding.profileId === undefined ? catalog.defaultProfileId : binding.profileId;
  return catalog.profiles.find((profile) => profile.id === id);
}
export const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(Catalog));
export const encodeBinding = Schema.encodeEffect(Schema.fromJsonString(StandardsBinding));
const decodeCatalog = Schema.decodeUnknownEffect(Schema.fromJsonString(Catalog));
const decodeBinding = Schema.decodeUnknownEffect(Schema.fromJsonString(StandardsBinding));
const encodeProposal = Schema.encodeEffect(Schema.fromJsonString(StandardsProposal));
const decodeProposal = Schema.decodeUnknownEffect(Schema.fromJsonString(StandardsProposal));
export const storageError = (cause: unknown) => new StandardsError({ reason: "storage", cause });

interface RecordRow {
  readonly document: string;
  readonly revision: number;
}
interface State {
  readonly catalog: Catalog;
  readonly binding: StandardsBinding;
  readonly revision: string;
  readonly nextRevision: number;
}

export class ProjectStandardsRepository extends Context.Service<
  ProjectStandardsRepository,
  {
    readonly read: (projectId: ProjectId | null) => Effect.Effect<State, StandardsError>;
    readonly requireProject: (projectId: ProjectId) => Effect.Effect<void, StandardsError>;
    readonly bindings: Effect.Effect<readonly StandardsBinding[], StandardsError>;
    readonly pending: (
      projectId: ProjectId,
    ) => Effect.Effect<readonly StandardsProposal[], StandardsError>;
    readonly hasPending: (
      threadId: ThreadId,
      projectId: ProjectId,
    ) => Effect.Effect<boolean, StandardsError>;
    readonly propose: (
      projectId: ProjectId,
      proposal: StandardsProposal,
    ) => Effect.Effect<void, StandardsError>;
    readonly changes: Stream.Stream<number>;
    readonly notify: Effect.Effect<void>;
  }
>()("t3/project/ProjectStandardsRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // As with CrossReviewStore, a numbered fork migration could mask an upstream migration with the same ID.
  yield* sql`
    CREATE TABLE IF NOT EXISTS k2_project_standards_revisions (
      scope TEXT NOT NULL,
      revision INTEGER NOT NULL,
      document TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      PRIMARY KEY (scope, revision)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS k2_project_standards_proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      proposal TEXT NOT NULL,
      decision TEXT,
      decided_by TEXT,
      decided_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS standards_pending_project ON k2_project_standards_proposals (project_id) WHERE decision IS NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS standards_pending_thread ON k2_project_standards_proposals (thread_id) WHERE decision IS NULL`;
  const changes = yield* SubscriptionRef.make(0);
  const latest = (scope: string | null) => sql`
    SELECT scope, document, revision FROM k2_project_standards_revisions
    WHERE scope = ${scope} ORDER BY revision DESC LIMIT 1
  `;
  return ProjectStandardsRepository.of({
    changes: SubscriptionRef.changes(changes),
    notify: SubscriptionRef.update(changes, (n) => n + 1),
    read: Effect.fn("ProjectStandardsRepository.read")(function* (projectId) {
      const rows = yield* sql<RecordRow & { scope: string }>`
          SELECT * FROM (${latest("")}) UNION ALL SELECT * FROM (${latest(projectId)})
        `;
      const environment = rows.find((row) => row.scope === "");
      const project = rows.find((row) => row.scope === projectId);
      const catalog = environment
        ? yield* decodeCatalog(environment.document)
        : { profiles: [], defaultProfileId: null };
      const binding = project ? yield* decodeBinding(project.document) : { rules: [] };
      const profile = selectedProfile(catalog, binding);
      return {
        catalog,
        binding,
        revision:
          projectId === null
            ? String(environment?.revision ?? 0)
            : `${profile?.id ?? ""}:${profile?.revision ?? 0}:${project?.revision ?? 0}`,
        nextRevision: ((projectId === null ? environment : project)?.revision ?? 0) + 1,
      };
    }, Effect.mapError(storageError)),
    requireProject: Effect.fn("ProjectStandardsRepository.requireProject")(function* (projectId) {
      const rows = yield* sql`
        SELECT 1 FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL
      `.pipe(Effect.mapError(storageError));
      if (!rows.length) return yield* new StandardsError({ reason: "invalid" });
    }),
    bindings: sql<RecordRow>`
      SELECT document, MAX(revision) AS revision FROM k2_project_standards_revisions
      JOIN projection_projects ON project_id = scope AND deleted_at IS NULL
      GROUP BY scope
    `.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeBinding(row.document))),
      Effect.mapError(storageError),
    ),
    pending: Effect.fn("ProjectStandardsRepository.pending")(function* (projectId) {
      const rows = yield* sql<{ proposal: string }>`
        SELECT proposal FROM k2_project_standards_proposals
        WHERE project_id = ${projectId} AND decision IS NULL ORDER BY rowid
      `;
      return yield* Effect.forEach(rows, (row) => decodeProposal(row.proposal));
    }, Effect.mapError(storageError)),
    hasPending: Effect.fn("ProjectStandardsRepository.hasPending")(function* (threadId, projectId) {
      const rows = yield* sql`
        SELECT 1 FROM k2_project_standards_proposals
        WHERE thread_id = ${threadId} AND project_id = ${projectId} AND decision IS NULL LIMIT 1
      `;
      return rows.length > 0;
    }, Effect.mapError(storageError)),
    propose: Effect.fn("ProjectStandardsRepository.propose")(function* (projectId, proposal) {
      const data = yield* encodeProposal(proposal);
      yield* sql`
        INSERT INTO k2_project_standards_proposals (id, project_id, thread_id, proposal)
        VALUES (${proposal.id}, ${projectId}, ${proposal.threadId}, ${data})
      `;
    }, Effect.mapError(storageError)),
  });
});

export const layer = Layer.effect(ProjectStandardsRepository, make);
