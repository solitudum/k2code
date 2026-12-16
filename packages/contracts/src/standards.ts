import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

import { VerificationPolicy, VerificationChecks } from "./verification.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const Text = TrimmedNonEmptyString.check(Schema.isMaxLength(3600));
export const StandardsRule = Schema.Struct({
  id: Id,
  kind: Schema.Literal("instruction"),
  value: Text,
  enabled: Schema.Boolean,
  source: Schema.Literals(["user", "preset", "agent"]),
  proposalId: Schema.optionalKey(Id),
  approvedAt: IsoDateTime,
  override: Schema.Boolean,
});
export type StandardsRule = typeof StandardsRule.Type;

export const StandardsProfile = Schema.Struct({
  id: Id,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  revision: Schema.Int,
  enabled: Schema.Boolean,
  verification: Schema.optionalKey(VerificationPolicy),
  rules: Schema.Array(StandardsRule),
});
export type StandardsProfile = typeof StandardsProfile.Type;

export const StandardsBinding = Schema.Struct({
  trustedDigest: Schema.optionalKey(Id),
  profileId: Schema.optionalKey(Schema.NullOr(Id)),
  verification: Schema.optionalKey(VerificationPolicy),
  rules: Schema.Array(StandardsRule),
});
export type StandardsBinding = typeof StandardsBinding.Type;

export const StandardsProposal = Schema.Struct({
  id: Id,
  threadId: ThreadId,
  revision: Id,
  before: Schema.NullOr(StandardsRule),
  value: Text,
  enabled: Schema.Boolean,
  checks: Schema.optionalKey(VerificationChecks),
  rationale: TrimmedNonEmptyString.check(Schema.isMaxLength(800)),
  createdAt: IsoDateTime,
});
export type StandardsProposal = typeof StandardsProposal.Type;

const StandardsProposalReview = Schema.Struct({
  ...StandardsProposal.fields,
  ruleId: Schema.optionalKey(Id),
  before: Schema.optionalKey(StandardsProposal.fields.before),
});
export type StandardsProposalReview = typeof StandardsProposalReview.Type;

const ProjectRules = Schema.Struct({
  revision: Id,
  binding: StandardsBinding,
  verification: Schema.optionalKey(VerificationPolicy),
  rules: Schema.Array(StandardsRule),
  trusted: Schema.optionalKey(Schema.Boolean),
});

export const StandardsSnapshot = Schema.Struct({
  ...ProjectRules.fields,
  defaultProfileId: Schema.NullOr(Id),
  profiles: Schema.Array(StandardsProfile),
  proposals: Schema.Array(StandardsProposalReview),
});
export type StandardsSnapshot = typeof StandardsSnapshot.Type;

export const StandardsUpdate = Schema.Union([
  StandardsSnapshot,
  Schema.TaggedStruct("changed", {
    proposals: StandardsSnapshot.fields.proposals,
    removed: Schema.Array(Id),
    project: Schema.optionalKey(ProjectRules),
  }),
]);
export type StandardsUpdate = typeof StandardsUpdate.Type;

export function applyStandardsUpdate(
  snapshot: StandardsSnapshot | undefined,
  update: StandardsUpdate,
) {
  if (!("_tag" in update)) return update;
  if (!snapshot) return undefined;
  const proposals = new Map(snapshot.proposals.map((proposal) => [proposal.id, proposal]));
  for (const id of update.removed) proposals.delete(id);
  for (const proposal of update.proposals) proposals.set(proposal.id, proposal);
  return { ...snapshot, ...update.project, proposals: [...proposals.values()] };
}

export function currentProposalRule(
  snapshot: StandardsSnapshot,
  proposal: StandardsProposalReview,
) {
  const id = proposal.ruleId ?? proposal.before?.id;
  return snapshot.rules.find((rule) => rule.id === id);
}

export const StandardsScope = Schema.Struct({ projectId: Schema.NullOr(ProjectId) });
const ProfileSelection = Schema.NullOr(Schema.Struct({ id: Id, revision: Schema.Int }));
export const StandardsSaveInput = Schema.Struct({
  ...StandardsScope.fields,
  revision: Id,
  change: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("configure"),
      profileId: Schema.optionalKey(Id),
      profile: Schema.optionalKey(ProfileSelection),
      verification: Schema.NullOr(VerificationPolicy),
      trust: Schema.Boolean,
      instruction: Schema.optionalKey(Text),
    }),
    Schema.Struct({ type: Schema.Literal("createProfile"), name: StandardsProfile.fields.name }),
    Schema.Struct({
      type: Schema.Literal("enableProfile"),
      profileId: Id,
      enabled: Schema.Boolean,
    }),
    Schema.Struct({ type: Schema.Literal("deleteProfile"), profileId: Id }),
    Schema.Struct({ type: Schema.Literal("select"), profile: ProfileSelection }),
    Schema.Struct({ type: Schema.Literal("reset"), defaultProfile: ProfileSelection }),
    Schema.Struct({
      type: Schema.Literal("saveRule"),
      profileId: Schema.optionalKey(Id),
      ruleId: Schema.optionalKey(Id),
      value: Text,
      enabled: Schema.Boolean,
    }),
    Schema.Struct({
      type: Schema.Literal("removeRule"),
      profileId: Schema.optionalKey(Id),
      ruleId: Id,
    }),
    Schema.Struct({
      type: Schema.Literal("approve"),
      proposalId: Id,
      value: Text,
      enabled: Schema.Boolean,
      reconcile: Schema.Boolean,
      checks: Schema.optionalKey(VerificationChecks),
    }),
    Schema.Struct({ type: Schema.Literal("reject"), proposalId: Id }),
  ]),
});
export type StandardsSaveInput = typeof StandardsSaveInput.Type;

export class StandardsError extends Schema.TaggedError<StandardsError>()("StandardsError", {
  reason: Schema.Literals([
    "storage",
    "stale",
    "limit",
    "invalid",
    "inUse",
    "pending",
    "size",
    "unconfigured",
    "running",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "storage":
        return "Could not access project standards.";
      case "stale":
        return "Project standards changed. Review the latest rules and try again.";
      case "size":
        return "The active project instructions exceed 3,600 UTF-8 bytes. Shorten or disable rules first.";
      case "inUse":
        return "Remove this profile from the default and any projects using it first.";
      case "limit":
        return "This profile or project has reached its rule or profile limit.";
      case "unconfigured":
        return "No checks are configured. Use /standards to set them up.";
      case "running":
        return "Verification is already running for this thread.";
      case "pending":
        return "Review pending proposals before adding more.";
      case "invalid":
        return "Check the profile, rule or proposal and try again.";
    }
  }
}
