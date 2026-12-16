import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import {
  type ProjectId,
  type StandardsBinding,
  StandardsError,
  type StandardsRule,
  type StandardsSnapshot,
  type ThreadId,
  type VerificationCheck,
  VerificationPolicy,
} from "@t3tools/contracts";
import { buildStandardsInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Repository from "./ProjectStandardsRepository.ts";

export function resolveRules(catalog: Repository.Catalog, binding: StandardsBinding) {
  const profile = Repository.selectedProfile(catalog, binding);
  const inherited = profile?.enabled ? profile.rules : [];
  const local = new Map(binding.rules.map((rule) => [rule.id, rule]));
  return [
    ...inherited.map((rule) => local.get(rule.id) ?? rule),
    ...binding.rules.filter((rule) => !rule.override),
  ];
}

export function resolveVerification(catalog: Repository.Catalog, binding: StandardsBinding) {
  const profile = Repository.selectedProfile(catalog, binding);
  return binding.verification ?? (profile?.enabled ? profile.verification : undefined);
}

const encodeTrust = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, VerificationPolicy])),
);
export const trustDigest = Effect.fn("ProjectStandardsService.trustDigest")(function* (
  projectId: ProjectId,
  policy: VerificationPolicy,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    workspace_root: string;
  }>`SELECT workspace_root FROM projection_projects WHERE project_id = ${projectId} AND deleted_at IS NULL`;
  if (!row) return yield* new StandardsError({ reason: "invalid" });
  const digest = yield* Digest.Digest;
  return Hex.encode(
    yield* digest.digest(
      Digest.sha256,
      new TextEncoder().encode(yield* encodeTrust([projectId, row.workspace_root, policy])),
    ),
  );
}, Effect.mapError(Repository.storageError));

export function instructions(rules: readonly StandardsRule[]) {
  return buildStandardsInstructions(rules.filter((rule) => rule.enabled).map((rule) => rule.value));
}

interface ProposalInput {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly revision: string;
  readonly ruleId?: string | undefined;
  readonly value: string;
  readonly enabled: boolean;
  readonly checks?: readonly VerificationCheck[] | undefined;
  readonly rationale: string;
}

export class ProjectStandardsService extends Context.Service<
  ProjectStandardsService,
  {
    readonly get: (
      projectId: ProjectId,
    ) => Effect.Effect<
      Pick<StandardsSnapshot, "revision" | "rules" | "verification" | "trusted">,
      StandardsError
    >;
    readonly resolve: (
      projectId: ProjectId,
    ) => Effect.Effect<{ block: string; digest: string } | undefined, StandardsError>;
    readonly propose: (input: ProposalInput) => Effect.Effect<string, StandardsError>;
    readonly subscribe: (
      projectId: ProjectId | null,
      summariesOnly?: boolean,
    ) => Stream.Stream<StandardsSnapshot, StandardsError>;
    readonly subscribePending: (
      threadId: ThreadId,
      projectId: ProjectId,
    ) => Stream.Stream<boolean, StandardsError>;
  }
>()("t3/project/ProjectStandardsService") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const repo = yield* Repository.ProjectStandardsRepository;
  const sql = yield* SqlClient.SqlClient;

  const get = Effect.fn("ProjectStandardsService.get")(
    function* (projectId: ProjectId) {
      const { catalog, binding, revision } = yield* repo.read(projectId);
      const verification = resolveVerification(catalog, binding);
      return {
        revision,
        rules: resolveRules(catalog, binding),
        ...(verification
          ? {
              verification,
              trusted: binding.trustedDigest === (yield* trustDigest(projectId, verification)),
            }
          : {}),
      };
    },
    Effect.provideService(Digest.Digest, digest),
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  const readTrust = (projectId: ProjectId, verification: VerificationPolicy) =>
    trustDigest(projectId, verification).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(SqlClient.SqlClient, sql),
    );

  const snapshot = Effect.fn("ProjectStandardsService.snapshot")(
    function* (projectId: ProjectId | null, summariesOnly = false) {
      const { catalog, binding, revision } = yield* repo.read(projectId);
      const rules = projectId === null ? [] : resolveRules(catalog, binding);
      const verification = resolveVerification(catalog, binding);
      const proposals = projectId === null ? [] : yield* repo.pending(projectId);
      return {
        revision,
        binding,
        ...(projectId && verification
          ? {
              verification,
              trusted: binding.trustedDigest === (yield* readTrust(projectId, verification)),
            }
          : {}),
        rules,
        proposals: proposals.map(({ before, ...proposal }) => {
          if (!before) return proposal;
          return rules.some((rule) => rule.id === before.id)
            ? { ...proposal, ruleId: before.id }
            : { ...proposal, before };
        }),
        defaultProfileId: projectId === null ? catalog.defaultProfileId : null,
        profiles:
          projectId !== null
            ? []
            : summariesOnly
              ? catalog.profiles.map(({ verification: _verification, ...profile }) => ({
                  ...profile,
                  rules: [],
                }))
              : catalog.profiles,
      };
    },
    sql.withTransaction,
    Effect.catchTags({ SqlError: (cause) => Effect.fail(Repository.storageError(cause)) }),
  );

  return ProjectStandardsService.of({
    get,
    resolve: Effect.fn("ProjectStandardsService.resolve")(function* (projectId) {
      const { rules, revision } = yield* get(projectId);
      const block = instructions(rules);
      if (!block) return undefined;
      const hash = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(revision + block))
        .pipe(Effect.mapError(Repository.storageError));
      return { block, digest: Hex.encode(hash) };
    }),
    subscribe: (projectId, summariesOnly) =>
      repo.changes.pipe(
        Stream.mapEffect(() => snapshot(projectId, summariesOnly)),
        Stream.changes,
      ),
    subscribePending: (threadId, projectId) =>
      repo.changes.pipe(
        Stream.mapEffect(() => repo.hasPending(threadId, projectId)),
        Stream.changes,
      ),
    propose: Effect.fn("ProjectStandardsService.propose")(
      function* (input) {
        const { projectId, threadId, ruleId, revision, value, enabled, rationale } = input;
        yield* repo.requireProject(projectId);
        const current = yield* get(projectId);
        if (current.revision !== revision) return yield* new StandardsError({ reason: "stale" });
        const before = current.rules.find((rule) => rule.id === ruleId) ?? null;
        if (ruleId !== undefined && before === null)
          return yield* new StandardsError({ reason: "invalid" });
        if ((yield* repo.pending(projectId)).length >= 20)
          return yield* new StandardsError({ reason: "pending" });
        const id = yield* random.uuidV4();
        yield* repo.propose(projectId, {
          id,
          threadId,
          revision,
          before,
          value,
          enabled,
          rationale,
          ...(input.checks?.length ? { checks: input.checks } : {}),
          createdAt: DateTime.formatIso(yield* DateTime.now),
        });
        return id;
      },
      sql.withTransaction,
      Effect.catchTags({ SqlError: (cause) => Effect.fail(Repository.storageError(cause)) }),
      Effect.tap(() => repo.notify),
    ),
  });
});

export const layer = Layer.effect(ProjectStandardsService, make).pipe(
  Layer.provide(Repository.layer),
);
