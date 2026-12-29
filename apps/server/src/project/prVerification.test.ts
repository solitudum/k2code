import type { VerificationCheck, VerificationResult } from "@t3tools/contracts/verification";
import { describe, expect, it } from "vite-plus/test";

import { type PrEvidence, withPrVerification } from "./prVerification.ts";

const head = "a18d942".padEnd(40, "0");
const previous = "b29e053".padEnd(40, "0");
const check = (name: string, phase: "fast" | "expensive", required = true): VerificationCheck => ({
  name,
  command: `run ${name}`,
  cwd: ".",
  phase,
  required,
  timeoutSeconds: 60,
});
const checks = [
  check("typecheck", "fast"),
  check("e2e", "expensive"),
  check("docs", "fast", false),
];
const ran = (
  item: VerificationCheck,
  status: VerificationResult["status"] = "verified",
): VerificationResult => ({
  ...item,
  status,
  durationMs: 8200,
  exitCode: status === "verified" ? 0 : 1,
  truncated: false,
});
const receipt: NonNullable<PrEvidence["receipt"]> = {
  commit: head,
  fingerprint: head,
  revision: "r1",
  status: "verified",
  trigger: "pr",
  inputs: [],
  results: checks.map((item) => ran(item)),
};
const { commit: _commit, ...withoutCommit } = receipt;
const evidence = (change: Partial<PrEvidence> = {}): PrEvidence => ({
  checks,
  revision: "r1",
  commit: head,
  receipt,
  ...change,
});
const section = (input: PrEvidence) => {
  const lines = withPrVerification("", input).split("\n");
  return { summary: lines[4], results: lines.slice(8).map((row) => row.split(" | ")[1]) };
};

describe("withPrVerification", () => {
  it.each([
    ["passing receipt", {}, "Commit `a18d942`: 2 of 2 required checks passed", "Passed"],
    [
      "receipt for the previous commit",
      { receipt: { ...receipt, commit: previous, fingerprint: previous } },
      "Commit `a18d942`: not verified, no checks ran for this commit",
      "Not run",
    ],
    [
      "receipt for a dirty tree on this commit",
      { receipt: { ...withoutCommit, fingerprint: `${head}:tree` } },
      "Commit `a18d942`: not verified, no checks ran for this commit",
      "Not run",
    ],
    [
      "receipt from before the checks changed",
      { revision: "r2" },
      "Commit `a18d942`: not verified, results are out of date",
      "Out of date",
    ],
    [
      "interrupted receipt",
      { receipt: { ...receipt, status: "interrupted" } },
      "Commit `a18d942`: not verified, checks were interrupted",
      "Not confirmed",
    ],
    [
      "unknown published commit",
      { commit: undefined },
      "Published commit unknown: not verified, K2 Code couldn't confirm the published commit",
      "Not run",
    ],
  ] satisfies [string, Partial<PrEvidence>, string, string][])(
    "never shows a pass that the %s does not prove",
    (_, change, summary, result) => {
      expect(section(evidence(change))).toEqual({ summary, results: [result, result, result] });
    },
  );

  it("states advisory failures and checks a turn did not run", () => {
    const failed = { ...receipt, status: "failed" as const };
    expect(
      section(
        evidence({
          receipt: {
            ...failed,
            results: [ran(checks[0]!), ran(checks[1]!, "failed"), ran(checks[2]!)],
          },
        }),
      ),
    ).toEqual({
      summary: "Commit `a18d942`: 1 of 2 required checks passed, 1 required check failed",
      results: ["Passed", "Failed", "Passed"],
    });
    expect(
      section(
        evidence({
          receipt: { ...receipt, trigger: "turn", results: [ran(checks[0]!), ran(checks[2]!)] },
        }),
      ),
    ).toEqual({
      summary: "Commit `a18d942`: 1 of 2 required checks passed, 1 required check not run",
      results: ["Passed", "Not run", "Passed"],
    });
  });

  it("keeps names from breaking the table or leaking paths and secrets", () => {
    const names = [
      "a | b `c` <b>*x*</b>",
      "/Users/me/repo/scripts/check.sh",
      "lint ghp_0123456789abcdefghij",
    ];
    const named = names.map((name, index) => ({ ...checks[index]!, name }));
    const body = withPrVerification("", {
      ...evidence(),
      checks: named,
      receipt: { ...receipt, results: named.map((item) => ran(item)) },
    });
    const rows = body.split("\n").slice(8);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.split("|")).toHaveLength(5);
    expect(rows.join("\n")).not.toMatch(/[`<*]|\/Users|ghp_|run /);
    expect(rows[2]).toContain("(optional)");
  });

  const block = withPrVerification("", evidence()).replace("## Verification\n\n", "");
  it.each([
    ["an empty body", "", `## Verification\n\n${block}`],
    [
      "a body without the section",
      "## Summary\nDid it\n",
      `## Summary\nDid it\n\n## Verification\n\n${block}\n`,
    ],
    [
      "author text in the section",
      "## Verification\n\nRan it on a phone.\n\n## Notes\nx",
      `## Verification\n\n${block}\n\nRan it on a phone.\n\n## Notes\nx`,
    ],
    [
      "an outdated block",
      `## Verification\n\n${block.replace("Passed", "Failed")}\n\nRan it.`,
      `## Verification\n\n${block}\n\nRan it.`,
    ],
    [
      "a heading inside a code fence",
      "```md\n## Verification\n```",
      `\`\`\`md\n## Verification\n\`\`\`\n\n## Verification\n\n${block}`,
    ],
    [
      "CRLF line endings",
      "## Verification\r\nRan it.\r\n",
      `## Verification\r\n\r\n${block.replaceAll("\n", "\r\n")}\r\n\r\nRan it.\r\n`,
    ],
  ])("places the block for %s, keeping author text, idempotently", (_, body, expected) => {
    const once = withPrVerification(body, evidence());
    expect(once).toBe(expected);
    expect(withPrVerification(once, evidence())).toBe(once);
  });
});
