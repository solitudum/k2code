import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  type StandardsBinding,
  StandardsError,
  type StandardsProposal,
  type StandardsRule,
  type StandardsSaveInput,
} from "@t3tools/contracts/standards";
import { VerificationChecks } from "@t3tools/contracts/verification";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Repository from "./ProjectStandardsRepository.ts";
import {
  instructions,
  resolveRules,
  resolveVerification,
  trustDigest,
} from "./ProjectStandardsService.ts";

const sameChecks = Schema.toEquivalence(VerificationChecks);
const isStandardsError = Schema.is(StandardsError);
type Change = StandardsSaveInput["change"];
type RuleChange = Extract<Change, { type: "saveRule" | "removeRule" | "approve" }>;

const editRules = Effect.fn("ProjectStandardsApprovalWrites.editRules")(function* (
  local: readonly StandardsRule[],
  current: readonly StandardsRule[],
  change: RuleChange,
  approvedAt: string,
  proposal?: StandardsProposal,
  source: "user" | "preset" = "user",
) {
  const id = change.type === "approve" ? proposal?.before?.id : change.ruleId;
  const existing = local.find((rule) => rule.id === id);
  if (change.type === "removeRule") {
    if (!existing) return yield* new StandardsError({ reason: "invalid" });
    return local.filter((rule) => rule !== existing);
  }
  const previous = current.find((rule) => rule.id === id);
  if (id !== undefined && !previous) return yield* new StandardsError({ reason: "stale" });
  const next: StandardsRule = {
    kind: "instruction",
    id: id ?? SecureRandom.uuidV4Unsafe(),
    value: change.value,
    enabled: change.enabled,
    override: existing?.override ?? previous !== undefined,
    approvedAt,
    ...(proposal ? { source: "agent", proposalId: proposal.id } : { source }),
  };
  return existing ? local.map((rule) => (rule === existing ? next : rule)) : [...local, next];
});

const editCatalog = Effect.fn("ProjectStandardsApprovalWrites.editCatalog")(function* (
  catalog: Repository.Catalog,
  bindings: readonly StandardsBinding[],
  change: Change,
  now: string,
) {
  const { profiles, defaultProfileId } = catalog;
  if (change.type === "createProfile") {
    if (profiles.length >= 24) return yield* new StandardsError({ reason: "limit" });
    if (profiles.some((profile) => profile.name === change.name))
      return yield* new StandardsError({ reason: "invalid" });
    const profile = {
      id: SecureRandom.uuidV4Unsafe(),
      name: change.name,
      enabled: true,
      revision: 1,
      rules: [],
    };
    return { ...catalog, profiles: [...profiles, profile] };
  }
  if (change.type === "select") return { ...catalog, defaultProfileId: change.profile?.id ?? null };
  if (!("profileId" in change)) return yield* new StandardsError({ reason: "invalid" });
  const profile = profiles.find((item) => item.id === change.profileId);
  if (!profile) return yield* new StandardsError({ reason: "invalid" });
  if (change.type === "deleteProfile") {
    if (
      defaultProfileId === profile.id ||
      bindings.some((binding) => binding.profileId === profile.id)
    )
      return yield* new StandardsError({ reason: "inUse" });
    return { ...catalog, profiles: profiles.filter((item) => item !== profile) };
  }
  if (change.type === "configure") {
    if (!change.verification || change.profile !== undefined || change.trust)
      return yield* new StandardsError({ reason: "invalid" });
    const rules = change.instruction
      ? yield* editRules(
          profile.rules,
          profile.rules,
          { type: "saveRule", value: change.instruction, enabled: true },
          now,
        )
      : profile.rules;
    const updated = {
      ...profile,
      rules,
      verification: change.verification,
      revision: profile.revision + 1,
    };
    return { ...catalog, profiles: profiles.map((item) => (item === profile ? updated : item)) };
  }
  const edit =
    change.type === "enableProfile"
      ? { enabled: change.enabled }
      : { rules: yield* editRules(profile.rules, profile.rules, change, now) };
  const updated = { ...profile, ...edit, revision: profile.revision + 1 };
  return { ...catalog, profiles: profiles.map((item) => (item === profile ? updated : item)) };
});

const editBinding = Effect.fn("ProjectStandardsApprovalWrites.editBinding")(function* (
  catalog: Repository.Catalog,
  binding: StandardsBinding,
  change: Change,
  now: string,
  proposal?: StandardsProposal,
): Effect.fn.Return<StandardsBinding, StandardsError> {
  switch (change.type) {
    case "reset":
      return { rules: [] };
    case "select": {
      const { trustedDigest: _trust, ...rest } = binding;
      return { ...rest, profileId: change.profile?.id ?? null };
    }
    case "configure": {
      const { trustedDigest: _trust, verification: _verification, ...rest } = binding;
      const rules = change.instruction
        ? yield* editRules(
            binding.rules,
            resolveRules(catalog, binding),
            { type: "saveRule", value: change.instruction, enabled: true },
            now,
            undefined,
            "preset",
          )
        : binding.rules;
      return {
        ...rest,
        rules,
        ...(change.profile !== undefined ? { profileId: change.profile?.id ?? null } : {}),
        ...(change.verification ? { verification: change.verification } : {}),
      };
    }
    case "approve":
    case "saveRule":
    case "removeRule":
      return {
        ...binding,
        rules: yield* editRules(
          binding.rules,
          resolveRules(catalog, binding),
          change,
          now,
          proposal,
        ),
      };
    default:
      return yield* new StandardsError({ reason: "invalid" });
  }
});

const validate = (rules: readonly StandardsRule[]) => {
  if (rules.length > 48 || rules.reduce((size, rule) => size + rule.value.length, 0) > 12000)
    return Effect.fail(new StandardsError({ reason: "limit" }));
  return Buffer.byteLength(instructions(rules)) > 3600
    ? Effect.fail(new StandardsError({ reason: "size" }))
    : Effect.void;
};

export class ProjectStandardsApprovalWrites extends Context.Service<
  ProjectStandardsApprovalWrites,
  {
    readonly save: (
      input: StandardsSaveInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, StandardsError>;
  }
>()("t3/project/ProjectStandardsApprovalWrites") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const repo = yield* Repository.ProjectStandardsRepository;
  const sql = yield* SqlClient.SqlClient;
  const digest = yield* Digest.Digest;
  return ProjectStandardsApprovalWrites.of({
    save: Effect.fn("ProjectStandardsApprovalWrites.save")(
      function* ({ projectId, revision, change }, sessionId) {
        if (projectId !== null) yield* repo.requireProject(projectId);
        const state = yield* repo.read(projectId);
        if (state.revision !== revision) return yield* new StandardsError({ reason: "stale" });
        if (
          change.type === "select" ||
          change.type === "reset" ||
          (change.type === "configure" && change.profile !== undefined)
        ) {
          const expected = change.type !== "reset" ? change.profile : change.defaultProfile;
          const id =
            change.type !== "reset" ? (expected?.id ?? null) : state.catalog.defaultProfileId;
          const profile = state.catalog.profiles.find((item) => item.id === id);
          if ((expected?.id ?? null) !== id || expected?.revision !== profile?.revision)
            return yield* new StandardsError({ reason: "stale" });
        }
        const now = DateTime.formatIso(yield* DateTime.now);
        let document: string;
        if (projectId === null) {
          const bindings = yield* repo.bindings;
          const catalog = yield* editCatalog(state.catalog, bindings, change, now);
          for (const profile of catalog.profiles) yield* validate(profile.rules);
          for (const binding of bindings) yield* validate(resolveRules(catalog, binding));
          document = yield* Repository.encodeCatalog(catalog);
        } else {
          let proposal: StandardsProposal | undefined;
          if (change.type === "approve" || change.type === "reject") {
            proposal = (yield* repo.pending(projectId)).find(
              (item) => item.id === change.proposalId,
            );
            if (
              !proposal ||
              (change.type === "approve" && proposal.revision !== revision && !change.reconcile)
            )
              return yield* new StandardsError({ reason: "stale" });
            yield* sql`
            UPDATE k2_project_standards_proposals SET decision = ${change.type},
              decided_by = ${sessionId}, decided_at = ${now} WHERE id = ${proposal.id}
          `;
            if (change.type === "reject") return;
          }
          let binding = yield* editBinding(state.catalog, state.binding, change, now, proposal);
          const policy = resolveVerification(state.catalog, binding);
          if (change.type === "configure" && change.trust && policy) {
            binding = { ...binding, trustedDigest: (yield* trustDigest(projectId, policy)).digest };
          }
          if (change.type === "approve" && proposal?.checks?.length) {
            if (!change.checks || !sameChecks(change.checks, proposal.checks))
              return yield* new StandardsError({ reason: "invalid" });
            const checks = [...(policy?.checks ?? []), ...change.checks];
            if (checks.length > 24) return yield* new StandardsError({ reason: "limit" });
            const { trustedDigest: _trust, ...rest } = binding;
            binding = { ...rest, verification: { strict: true, retryLimit: 0, ...policy, checks } };
          }
          if (binding.rules.length > 48) return yield* new StandardsError({ reason: "limit" });
          yield* validate(resolveRules(state.catalog, binding));
          document = yield* Repository.encodeBinding(binding);
        }
        yield* sql`
        INSERT INTO k2_project_standards_revisions (scope,revision,document,approved_by,approved_at)
        VALUES (${projectId ?? ""},${state.nextRevision},${document},${sessionId},${now})
      `;
      },
      sql.withTransaction,
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError((cause) =>
        isStandardsError(cause) ? cause : Repository.storageError(cause),
      ),
      Effect.tap(() => repo.notify),
    ),
  });
});

export const layer = Layer.effect(ProjectStandardsApprovalWrites, make).pipe(
  Layer.provide(Repository.layer),
);
