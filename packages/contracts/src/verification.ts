import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProjectId, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const label = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
export const VerificationCheck = Schema.Struct({
  name: label,
  command: Schema.String.check(
    Schema.isMaxLength(1024),
    Schema.isPattern(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/),
  ),
  cwd: TrimmedNonEmptyString.check(
    Schema.isMaxLength(256),
    Schema.isPattern(
      /^(?![/\\]|.*:|.*(?:^|[/\\])\.\.(?:[/\\]|$))[^\x00-\x1f\u202a-\u202e\u2066-\u2069]+$/,
    ),
  ),
  required: Schema.Boolean,
  phase: Schema.Literals(["fast", "expensive"]),
  timeoutSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 900 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(300)),
  ),
});
export type VerificationCheck = typeof VerificationCheck.Type;
export const VerificationChecks = Schema.Array(VerificationCheck).check(Schema.isMaxLength(24));
export const VerificationPolicy = Schema.Struct({
  checks: VerificationChecks,
  strict: Schema.Boolean,
  retryLimit: Schema.Literals([0, 1, 2]),
});
export type VerificationPolicy = typeof VerificationPolicy.Type;

export const verificationPresets = [
  "TypeScript web",
  "Node service",
  "Library/package",
  "Python service",
  "Go",
  "Rust",
  "React Native",
  "Monorepo",
] as const;
export const VerificationPreset = Schema.Literals(verificationPresets);
export type VerificationPreset = typeof VerificationPreset.Type;
export const StandardsDetectInput = Schema.Struct({
  projectId: ProjectId,
  preset: Schema.optionalKey(VerificationPreset),
});
export const StandardsDetection = Schema.Struct({
  preset: VerificationPreset,
  instruction: Schema.String,
  checks: VerificationChecks,
});
export type StandardsDetection = typeof StandardsDetection.Type;

export const VerificationStatus = Schema.Literals([
  "queued",
  "checking",
  "verified",
  "failed",
  "cancelled",
  "interrupted",
  "unverified",
  "stale",
  "blocked",
  "skipped",
  "timeout",
]);
export type VerificationStatus = typeof VerificationStatus.Type;
export const VerificationSummary = Schema.Struct({
  id: Schema.String,
  runId: Schema.NullOr(RunId),
  status: VerificationStatus,
  trusted: Schema.optionalKey(Schema.Boolean),
  completed: Schema.Int,
  total: Schema.Int,
  failed: Schema.Int,
  durationMs: Schema.Int,
});
export type VerificationSummary = typeof VerificationSummary.Type;
export const VerificationResult = Schema.Struct({
  ...VerificationCheck.fields,
  status: VerificationStatus,
  durationMs: Schema.Int,
  exitCode: Schema.NullOr(Schema.Int),
  truncated: Schema.Boolean,
});
export type VerificationResult = typeof VerificationResult.Type;
export const VerificationDetails = Schema.Struct({
  ...VerificationSummary.fields,
  reason: Schema.optionalKey(
    Schema.Literals(["checkpoint", "directory", "command", "storage", "internal"]),
  ),
  results: Schema.Array(VerificationResult),
});
export type VerificationDetails = typeof VerificationDetails.Type;
export const VerificationThread = Schema.Struct({ threadId: ThreadId });
export const VerificationJob = Schema.Struct({
  threadId: ThreadId,
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
});
export const VerificationLogInput = Schema.Struct({
  ...VerificationJob.fields,
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65536 })),
});
export const VerificationLog = Schema.Struct({
  text: Schema.String,
  next: Schema.NullOr(Schema.Int),
});
export type VerificationLog = typeof VerificationLog.Type;
export function verificationActive(status: VerificationStatus) {
  return status === "queued" || status === "checking";
}
