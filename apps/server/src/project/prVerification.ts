import type {
  VerificationCheck,
  VerificationResult,
  VerificationStatus,
} from "@t3tools/contracts/verification";
import { scrubFeedbackText } from "@t3tools/shared/telemetryScrub";
import type { Job } from "./VerificationStore.ts";

const HEADING = "### Checks run by K2 Code";
const COLUMNS = "| Check | Result | Duration |";
const SUMMARY =
  /^(?:Commit `[0-9a-f]{7}`(?: \(same content as a checked turn\))?|Published commit unknown): /;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const SECTION = /^ {0,3}##[ \t]+verification[ \t]*(?:#+[ \t]*)?$/i;

const LABELS = {
  queued: "Not run",
  checking: "Not run",
  verified: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  unverified: "Could not run",
  stale: "Out of date",
  blocked: "Blocked",
  skipped: "Skipped",
  timeout: "Timed out",
} satisfies Record<VerificationStatus, string>;

const UNFINISHED = {
  queued: "checks were still running",
  checking: "checks were still running",
  cancelled: "checks were cancelled",
  interrupted: "checks were interrupted",
  unverified: "checks could not finish",
  stale: "results are out of date",
  blocked: "checks were blocked",
  skipped: "checks were skipped",
  timeout: "checks timed out",
} satisfies Record<Exclude<VerificationStatus, "verified" | "failed">, string>;

type PrReceipt = Pick<
  Job,
  "commit" | "fingerprint" | "revision" | "status" | "trigger" | "inputs" | "results"
> & { readonly sameTreeAs?: string };

export interface PrEvidence {
  readonly checks: readonly VerificationCheck[];
  readonly revision: string;
  /** The commit the pull request's head branch points at, when K2 Code could read it. */
  readonly commit: string | undefined;
  readonly receipt: PrReceipt | null;
}

function cell(name: string) {
  const text = scrubFeedbackText(name.replaceAll(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim(), [], 80).text;
  return text.replaceAll(/[\\`*_~[\]<>|&#!@$]/gu, (c) => `&#${c.codePointAt(0)};`) || "Unnamed";
}

function duration(ms: number) {
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const count = (n: number, kind: string, outcome: string) =>
  `${n} ${kind} check${n === 1 ? "" : "s"} ${outcome}`;

const sameCheck = (check: VerificationCheck, result: VerificationResult | undefined) =>
  result !== undefined &&
  check.name === result.name &&
  check.command === result.command &&
  check.cwd === result.cwd &&
  check.required === result.required &&
  check.phase === result.phase &&
  check.timeoutSeconds === result.timeoutSeconds;

function render({ checks, revision, commit, receipt }: PrEvidence) {
  const head = commit && /^[0-9a-f]{40,64}$/.test(commit) ? commit : undefined;
  const matched =
    head &&
    ((receipt?.commit === head && receipt.fingerprint === head) || receipt?.sameTreeAs === head)
      ? receipt
      : null;
  const ran =
    matched?.trigger === "turn" ? checks.filter((check) => check.phase === "fast") : checks;
  const current =
    matched &&
    matched.revision === revision &&
    matched.inputs.length <= 1 &&
    matched.status !== "stale" &&
    matched.results.length === ran.length &&
    ran.every((check, index) => sameCheck(check, matched.results[index]))
      ? matched
      : null;
  const status = current?.status;
  const complete = status === "verified" || status === "failed";
  const resultOf = (check: VerificationCheck) => current?.results[ran.indexOf(check)];

  const rows = checks.map((check) => {
    const result = resultOf(check);
    const label = !matched
      ? LABELS.queued
      : !current
        ? LABELS.stale
        : !result
          ? LABELS.queued
          : !complete && result.status === "verified"
            ? "Not confirmed"
            : LABELS[result.status];
    const time =
      complete && result && (result.exitCode !== null || result.status === "timeout")
        ? duration(result.durationMs)
        : "";
    return `| ${cell(check.name)}${check.required ? "" : " (optional)"} | ${label} | ${time} |`;
  });

  const required = checks.filter((check) => check.required);
  const pool = required.length ? required : checks;
  const kind = required.length ? "required" : "optional";
  const outcomes = pool.map((check) => resultOf(check)?.status);
  const passed = outcomes.filter((outcome) => outcome === "verified").length;
  const failed = outcomes.filter((outcome) => outcome === "failed" || outcome === "timeout").length;
  const missing = outcomes.filter((outcome) => outcome === undefined).length;
  const summary = !head
    ? "not verified, K2 Code couldn't confirm the published commit"
    : !matched
      ? "not verified, no checks ran for this commit"
      : status === undefined
        ? `not verified, ${UNFINISHED.stale}`
        : status !== "verified" && status !== "failed"
          ? `not verified, ${UNFINISHED[status]}`
          : [
              `${passed} of ${count(pool.length, kind, "passed")}`,
              ...(failed ? [count(failed, kind, "failed")] : []),
              ...(missing ? [count(missing, kind, "not run")] : []),
            ].join(", ");
  const subject = head ? `Commit \`${head.slice(0, 7)}\`` : "Published commit unknown";
  const basis = complete && current?.sameTreeAs ? " (same content as a checked turn)" : "";
  return [HEADING, "", `${subject}${basis}: ${summary}`, "", COLUMNS, "|---|---|---:|", ...rows];
}

const nextFilled = (lines: readonly string[], from: number) => {
  let index = from;
  while (index < lines.length && !lines[index]!.trim()) index++;
  return index;
};

// Only the generated summary and table belong to the block; author text after it stays.
function blockEnd(lines: readonly string[], start: number) {
  const summary = nextFilled(lines, start + 1);
  if (!SUMMARY.test(lines[summary] ?? "")) return start + 1;
  const table = nextFilled(lines, summary + 1);
  if (lines[table] !== COLUMNS) return summary + 1;
  let end = table + 1;
  while (lines[end]?.startsWith("|")) end++;
  return end;
}

/** Puts the canonical checks block first in the body's `## Verification` section. */
export function withPrVerification(body: string, evidence: PrEvidence) {
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const ending = lines.length > 1 && lines.at(-1) === "" ? eol : "";
  if (ending) lines.pop();
  let section = -1;
  let fence = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        line.trim() === marker
      )
        fence = "";
    } else if (marker) fence = marker;
    else if (line === HEADING) {
      lines.splice(index, blockEnd(lines, index) - index);
      index--;
    } else if (section < 0 && SECTION.test(line)) section = index;
  }
  const block = render(evidence);
  if (section < 0) {
    while (lines.length && !lines.at(-1)!.trim()) lines.pop();
    lines.push(...(lines.length ? [""] : []), "## Verification", "", ...block);
  } else {
    const rest = nextFilled(lines, section + 1);
    lines.splice(
      section + 1,
      rest - section - 1,
      "",
      ...block,
      ...(rest < lines.length ? [""] : []),
    );
  }
  return lines.join(eol) + ending;
}
