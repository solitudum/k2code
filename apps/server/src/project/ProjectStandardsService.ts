import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type StandardsBinding,
  StandardsError,
  type StandardsRule,
  type StandardsSnapshot,
  type StandardsUpdate,
} from "@t3tools/contracts/standards";
import { type VerificationCheck, VerificationPolicy } from "@t3tools/contracts/verification";
import { buildStandardsInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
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
  const fs = yield* FileSystem.FileSystem;
  const workspace = yield* fs.realPath(row.workspace_root);
  const digest = yield* Digest.Digest;
  return {
    workspace,
    digest: Hex.encode(
      yield* digest.digest(
        Digest.sha256,
        new TextEncoder().encode(yield* encodeTrust([projectId, workspace, policy])),
      ),
    ),
  };
}, Effect.mapError(Repository.storageError));

export function instructions(rules: readonly StandardsRule[]) {
  return buildStandardsInstructions(rules.filter((rule) => rule.enabled).map((rule) => rule.value));
}

function projectUpdate(
  previous: StandardsSnapshot | undefined,
  next: StandardsSnapshot,
): StandardsUpdate {
  if (
    !previous ||
    next.defaultProfileId !== previous.defaultProfileId ||
    !Equal.equals(next.profiles, previous.profiles) ||
    (!next.verification && previous.verification)
  )
    return next;
  const pending = new Map(previous.proposals.map((proposal) => [proposal.id, proposal]));
  const proposals = next.proposals.filter((proposal) => {
    const prior = pending.get(proposal.id);
    pending.delete(proposal.id);
    return !Equal.equals(prior, proposal);
  });
  const { revision, binding, rules, verification, trusted } = next;
  const changed =
    revision !== previous.revision ||
    trusted !== previous.trusted ||
    !Equal.equals(verification, previous.verification);
  return {
    _tag: "changed",
    proposals,
    removed: [...pending.keys()],
    ...(changed
      ? {
          project: {
            revision,
            binding,
            rules,
            ...(verification ? { verification, trusted: trusted === true } : {}),
          },
        }
      : {}),
  };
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
    readonly verificationState: (projectId: ProjectId) => Effect.Effect<
      Pick<StandardsSnapshot, "revision" | "rules" | "verification" | "trusted"> & {
        readonly identity?: { readonly digest: string; readonly workspace: string };
      },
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
    readonly subscribeChanges: (
      projectId: ProjectId,
    ) => Stream.Stream<StandardsUpdate, StandardsError>;
    readonly subscribePending: (
      threadId: ThreadId,
      projectId: ProjectId,
    ) => Stream.Stream<boolean, StandardsError>;
  }
>()("t3/project/ProjectStandardsService") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const repo = yield* Repository.ProjectStandardsRepository;
  const sql = yield* SqlClient.SqlClient;

  const readTrust = (projectId: ProjectId, verification: VerificationPolicy) =>
    trustDigest(projectId, verification).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => undefined),
    );
  const verificationState = Effect.fn("ProjectStandardsService.verificationState")(function* (
    projectId: ProjectId,
  ) {
    const { catalog, binding, revision } = yield* repo.read(projectId);
    const verification = resolveVerification(catalog, binding);
    const identity = verification ? yield* readTrust(projectId, verification) : undefined;
    return {
      revision,
      rules: resolveRules(catalog, binding),
      ...(identity ? { identity } : {}),
      ...(verification
        ? { verification, trusted: !!identity && binding.trustedDigest === identity.digest }
        : {}),
    };
  });

  const get = (projectId: ProjectId) =>
    verificationState(projectId).pipe(Effect.map(({ identity: _identity, ...state }) => state));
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
              trusted:
                !!binding.trustedDigest &&
                binding.trustedDigest === (yield* readTrust(projectId, verification))?.digest,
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

  const subscribe = (projectId: ProjectId | null, summariesOnly?: boolean) =>
    repo.changes.pipe(
      Stream.mapEffect(() => snapshot(projectId, summariesOnly)),
      Stream.changes,
    );

  return ProjectStandardsService.of({
    get,
    verificationState,
    resolve: Effect.fn("ProjectStandardsService.resolve")(function* (projectId) {
      const { rules } = yield* get(projectId);
      const block = instructions(rules);
      if (!block) return undefined;
      const hash = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(block))
        .pipe(Effect.mapError(Repository.storageError));
      return { block, digest: Hex.encode(hash) };
    }),
    subscribe,
    subscribeChanges: (projectId) =>
      subscribe(projectId).pipe(
        Stream.mapAccum(
          (): StandardsSnapshot | undefined => undefined,
          (previous, next) => [next, [projectUpdate(previous, next)]] as const,
        ),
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
