import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  type AuthSessionId,
  type StandardsBinding,
  StandardsError,
  type StandardsProposal,
  type StandardsRule,
  type StandardsSaveInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Repository from "./ProjectStandardsRepository.ts";
import { instructions, resolveRules } from "./ProjectStandardsService.ts";

const isStandardsError = Schema.is(StandardsError);
type Change = StandardsSaveInput["change"];
type RuleChange = Extract<Change, { type: "saveRule" | "removeRule" | "approve" }>;

const editRules = Effect.fn("ProjectStandardsApprovalWrites.editRules")(function* (
  local: readonly StandardsRule[],
  current: readonly StandardsRule[],
  change: RuleChange,
  approvedAt: string,
  proposal?: StandardsProposal,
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
    ...(proposal ? { source: "agent", proposalId: proposal.id } : { source: "user" }),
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
    case "select":
      return { ...binding, profileId: change.profile?.id ?? null };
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
  const repo = yield* Repository.ProjectStandardsRepository;
  const sql = yield* SqlClient.SqlClient;
  return ProjectStandardsApprovalWrites.of({
    save: Effect.fn("ProjectStandardsApprovalWrites.save")(
      function* ({ projectId, revision, change }, sessionId) {
        if (projectId !== null) yield* repo.requireProject(projectId);
        const state = yield* repo.read(projectId);
        if (state.revision !== revision) return yield* new StandardsError({ reason: "stale" });
        if (change.type === "select" || change.type === "reset") {
          const expected = change.type === "select" ? change.profile : change.defaultProfile;
          const id =
            change.type === "select" ? (expected?.id ?? null) : state.catalog.defaultProfileId;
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
          const binding = yield* editBinding(state.catalog, state.binding, change, now, proposal);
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
