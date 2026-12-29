import {
  CROSS_REVIEW_ROUND_CEILING,
  CrossReviewSeverity,
  type CrossReviewApply,
  type CrossReviewDecision,
  type CrossReviewEndReason,
  type CrossReviewFalseAlarm,
  type CrossReviewFinding,
  type CrossReviewTrackRecord,
  type CrossReviewLoop,
  type CrossReviewMaxRounds,
  type CrossReviewReport,
  type CrossReviewResponse,
  type CrossReviewReview,
  type CrossReviewRound,
} from "@t3tools/contracts/crossReview";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;

const roundLimit = (maxRounds: CrossReviewMaxRounds): number =>
  maxRounds === "untilClean" ? CROSS_REVIEW_ROUND_CEILING : maxRounds;

/** One short, distinct prefix per reviewer label, so finding ids read as C1, A2, CL3. */
export const findingPrefixes = (labels: ReadonlyArray<string>): ReadonlyArray<string> => {
  const taken = new Set<string>();
  return labels.map((label, index) => {
    const letters = label.replace(/[^A-Za-z]/g, "").toUpperCase();
    for (let length = 1; length <= Math.min(3, letters.length); length += 1) {
      const candidate = letters.slice(0, length);
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
    const fallback = `R${index + 1}`;
    taken.add(fallback);
    return fallback;
  });
};

export const reviewerKeys = (selections: ReadonlyArray<ModelSelection>): ReadonlyArray<string> => {
  const seen = new Map<string, number>();
  return selections.map((selection) => {
    const base = `${selection.instanceId}:${selection.model}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  });
};

const findingCount = (loop: Pick<CrossReviewLoop, "rounds">, reviewerKey: string) =>
  loop.rounds
    .flatMap((round) => round.reviews)
    .filter((review) => review.reviewerKey === reviewerKey)
    .reduce((total, review) => total + review.findings.length, 0);

export const MAX_FINDINGS_PER_REVIEW = 40;

const findingTitle = (title: string) => clip(title.trim() || "Untitled finding", 300);

const alarmKey = (finding: {
  readonly file?: string | null | undefined;
  readonly title: string;
}) => {
  const normalize = (text: string) => text.toLowerCase().replace(/\s+/gu, " ").trim();
  const file = normalize(finding.file ?? "")
    .replace(/^[`'“"‘ ]+|[`'”"’.,:;!? ]+$/gu, "")
    .replace(/:\d+(?::\d+)?$/u, "")
    .split(/[\\/]/u)
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
  if (!file) return null;
  const title = normalize(findingTitle(finding.title)).replace(/^[\p{P}` ]+|[\p{P}` ]+$/gu, "");
  return JSON.stringify([file, title]);
};

export const filterFalseAlarms = (
  report: CrossReviewReport,
  alarms: ReadonlyArray<CrossReviewFalseAlarm>,
) => {
  if (!alarms.length) return { report, hidden: 0, hiddenTitles: [] };
  const hiddenTitles = new Set<string>();
  const keys = new Set(alarms.map(alarmKey));
  const findings = report.findings.filter((finding) => {
    const key = alarmKey(finding);
    if (key === null || !keys.has(key)) return true;
    if (hiddenTitles.size < MAX_FINDINGS_PER_REVIEW) hiddenTitles.add(findingTitle(finding.title));
    return false;
  });
  return {
    report: { ...report, findings },
    hidden: report.findings.length - findings.length,
    hiddenTitles: [...hiddenTitles],
  };
};

/** Ids keep counting across rounds, so a finding is never confused with an earlier one. */
export const assignFindingIds = (
  loop: Pick<CrossReviewLoop, "rounds">,
  review: Pick<CrossReviewReview, "reviewerKey" | "findingPrefix">,
  report: CrossReviewReport,
): ReadonlyArray<CrossReviewFinding> => {
  const start = findingCount(loop, review.reviewerKey);
  // Every loop update carries all its findings to each watching client, so a runaway list is cut.
  const kept = [...report.findings]
    .sort(
      (left, right) =>
        CrossReviewSeverity.literals.indexOf(left.severity) -
        CrossReviewSeverity.literals.indexOf(right.severity),
    )
    .slice(0, MAX_FINDINGS_PER_REVIEW);
  return kept.map((finding, index) => ({
    id: `${review.findingPrefix}${start + index + 1}`,
    severity: finding.severity,
    title: findingTitle(finding.title),
    ...(finding.file === undefined || finding.file.trim() === ""
      ? {}
      : { file: finding.file.trim() }),
    ...(finding.line === undefined || finding.line < 1 ? {} : { line: finding.line }),
    detail: clip(finding.detail, 6_000),
    ...(finding.suggestion === undefined || finding.suggestion.trim() === ""
      ? {}
      : { suggestion: clip(finding.suggestion, 3_000) }),
  }));
};

const roundFindings = (round: Pick<CrossReviewRound, "reviews">) =>
  round.reviews.flatMap((review) =>
    review.findings.map((finding) => ({ finding, reviewerLabel: review.label })),
  );

export const sentFindings = (loop: CrossReviewLoop, round: CrossReviewRound) => {
  const excluded = new Set(round.apply?.excludedFindingIds ?? []);
  const rulings = new Set(round.apply?.rulings?.map((ruling) => ruling.findingId));
  const current = roundFindings(round).filter(({ finding }) => !excluded.has(finding.id));
  if (rulings.size === 0) return current;
  return [
    ...loop.rounds
      .filter((entry) => entry.number < round.number)
      .flatMap(roundFindings)
      .filter(({ finding }) => rulings.has(finding.id)),
    ...current,
  ];
};

function emptyRecord({ instanceId, model }: ModelSelection) {
  return {
    modelSelection: { instanceId, model },
    rounds: 0,
    blocker: 0,
    major: 0,
    minor: 0,
    nit: 0,
    accepted: 0,
    rejected: 0,
    deferred: 0,
    falseAlarms: 0,
  };
}

export const reviewerTrackRecords = (
  loops: ReadonlyArray<CrossReviewLoop>,
  alarms: ReadonlyArray<Pick<CrossReviewFalseAlarm, "loopId" | "findingId">>,
): ReadonlyArray<CrossReviewTrackRecord> => {
  const records = new Map<string, ReturnType<typeof emptyRecord>>();
  const marked = new Set(
    alarms.map(({ loopId, findingId }) => JSON.stringify([loopId, findingId])),
  );
  for (const loop of loops) {
    const decisions = new Map(
      loop.rounds.flatMap(
        (round) =>
          round.apply?.decisions.map(({ findingId, decision }) => [findingId, decision] as const) ??
          [],
      ),
    );
    for (const { findingId } of loop.pendingRulings ?? []) decisions.set(findingId, "accepted");
    for (const { apply } of loop.rounds) {
      if (apply?.status === "failed" || apply?.status === "stopped") continue;
      for (const { findingId } of apply?.rulings ?? []) decisions.set(findingId, "accepted");
    }
    for (const round of loop.rounds) {
      const counted = new Set<string>();
      for (const review of round.reviews) {
        if (review.status !== "completed") continue;
        const { instanceId, model } = review.modelSelection;
        const key = JSON.stringify([instanceId, model]);
        const record = records.get(key) ?? emptyRecord(review.modelSelection);
        records.set(key, record);
        if (!counted.has(key)) record.rounds++;
        counted.add(key);
        for (const finding of review.findings) {
          record[finding.severity]++;
          const outcome = marked.has(JSON.stringify([loop.id, finding.id]))
            ? "falseAlarms"
            : decisions.get(finding.id);
          if (outcome !== undefined) record[outcome]++;
        }
      }
    }
  }
  return Array.from(records.values(), (record) => {
    const decided = record.accepted + record.rejected + record.falseAlarms;
    return { ...record, signalRate: decided === 0 ? null : record.accepted / decided };
  });
};

/** Keeps one decision per finding that was sent, in the order the findings were. */
export const normalizeDecisions = (
  sent: ReadonlyArray<Pick<CrossReviewFinding, "id">>,
  response: CrossReviewResponse,
): ReadonlyArray<CrossReviewDecision> => {
  const byId = new Map<string, CrossReviewDecision>();
  for (const decision of response.decisions) {
    const id = decision.findingId.trim().toUpperCase();
    if (!byId.has(id))
      byId.set(id, { ...decision, findingId: id, reason: clip(decision.reason, 2_000) });
  }
  return sent.flatMap((finding) => {
    const decision = byId.get(finding.id.toUpperCase());
    return decision === undefined ? [] : [{ ...decision, findingId: finding.id }];
  });
};

/** How a round ends once every reviewer is done: on to the implementer, or the loop is over. */
export const afterReviews = (
  round: Pick<CrossReviewRound, "reviews">,
): { readonly end: CrossReviewEndReason } | { readonly end: null } => {
  const finished = round.reviews.filter((review) => review.status === "completed");
  if (finished.length === 0) return { end: "reviewers_failed" };
  return finished.every((review) => review.findings.length === 0)
    ? { end: "approved" }
    : { end: null };
};

/** How a loop goes on once the implementer answered a round. */
export const afterApply = (
  loop: Pick<CrossReviewLoop, "config">,
  round: Pick<CrossReviewRound, "number">,
  apply: Pick<CrossReviewApply, "decisions" | "unchanged">,
): CrossReviewEndReason | null => {
  const accepted = apply.decisions.some((decision) => decision.decision === "accepted");
  if (!accepted || apply.unchanged === true) return "nothing_accepted";
  if (round.number >= roundLimit(loop.config.maxRounds)) return "max_rounds";
  return null;
};
