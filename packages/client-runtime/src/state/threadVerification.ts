import type {
  VerificationStatus,
  VerificationDetails,
  VerificationPreset,
  VerificationSummary,
  VerificationPolicy,
  VerificationCheck,
} from "@t3tools/contracts";
import { msg, mFallback, type M } from "gt-i18n";

export const standardsPrompt = msg(
  "Help me set up project standards. Inspect this repository’s manifests, scripts and CI without running checks. Use t3_standards detect and get. Ask me about conventions, restrictions, fast checks, acceptable runtime and exceptions. Then propose an instruction with the agreed checks using t3_standards. Wait for my approval in Project standards.",
);

export function presetLabel(preset: VerificationPreset, m: M = mFallback) {
  switch (preset) {
    case "TypeScript web":
      return m(msg("TypeScript web"));
    case "Node service":
      return m(msg("Node service"));
    case "Library/package":
      return m(msg("Library/package"));
    case "Python service":
      return m(msg("Python service"));
    case "Monorepo":
      return m(msg("Monorepo"));
    default:
      return preset;
  }
}

export const emptyPolicy: VerificationPolicy = { checks: [], strict: true, retryLimit: 0 };
export const blankCheck: VerificationCheck = {
  name: "",
  command: "",
  cwd: ".",
  phase: "fast",
  required: true,
  timeoutSeconds: 300,
};
export function checkStatus(status: VerificationStatus, m: M = mFallback) {
  switch (status) {
    case "queued":
      return m(msg("Queued"));
    case "checking":
      return m(msg("Checking"));
    case "verified":
      return m(msg("Verified"));
    case "failed":
      return m(msg("Failed"));
    case "cancelled":
      return m(msg("Cancelled"));
    case "interrupted":
      return m(msg("Interrupted"));
    case "unverified":
      return m(msg("Unverified"));
    case "stale":
      return m(msg("Stale"));
    case "blocked":
      return m(msg("Blocked"));
    case "skipped":
      return m(msg("Skipped"));
    case "timeout":
      return m(msg("Timed out"));
  }
}
export function verificationReason(
  reason: NonNullable<VerificationDetails["reason"]>,
  m: M = mFallback,
) {
  switch (reason) {
    case "checkpoint":
      return m(msg("K2 Code couldn’t read the project’s Git checkpoints."));
    case "directory":
      return m(msg("K2 Code couldn’t access the working directory."));
    case "command":
      return m(msg("K2 Code couldn’t run the check command."));
    case "storage":
      return m(msg("K2 Code couldn’t access the verification data."));
    case "internal":
      return m(msg("An unexpected error stopped verification. Try again."));
  }
}

export function verificationLabel(job: VerificationSummary, m: M = mFallback) {
  const status = checkStatus(job.status, m);
  const progress = job.completed + "/" + job.total;
  if (job.status === "checking") return status + " " + progress;
  if (job.status === "verified")
    return (
      status + " · " + progress + " · " + m(msg`${{ seconds: Math.round(job.durationMs / 1000) }}s`)
    );
  if (job.status === "failed")
    return (
      status +
      " · " +
      (job.failed === 1 ? m(msg("1 check")) : m(msg`${{ count: job.failed }} checks`))
    );
  return status;
}
