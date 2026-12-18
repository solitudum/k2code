import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

// Recorded from `agy usage --json` 1.6.0 on a Google Workspace Team account.
const WORKSPACE_USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\t\tYour Gemini usage draws from your quota, with optional pay-as-you-go overages managed by your administrator. Contact your administrator for usage details.\t\nThird-Party Models\t\tNot included in base quota. Usage is billed pay-as-you-go. Contact your administrator for access.\t\n",
  duration_seconds: 0,
  num_turns: 0,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
  },
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          description:
            "Your Gemini usage draws from your quota, with optional pay-as-you-go overages managed by your administrator. Contact your administrator for usage details.",
          buckets: [],
        },
        {
          name: "Third-Party Models",
          description:
            "Not included in base quota. Usage is billed pay-as-you-go. Contact your administrator for access.",
          buckets: [],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
  readonly useSystemKeyring?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  const keyringHome = path.join(root, "keyring-home");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin" },
    keyringHome: input.useSystemKeyring ? keyringHome : undefined,
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  return yield* usage.probe;
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const result = yield* probeWith({
          useSystemKeyring: true,
          script: [
            `[ "$1 $2" = "usage --json" ] || exit 9`,
            `[ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = 1 ] || exit 7`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect(result.accountKind).toBe("personal");
        expect(result.limits.unavailable).toBeUndefined();
        expect(result.limits.windows).toEqual([
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-02T20:37:12.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: expect.closeTo(56.72, 2),
            resetsAt: "2026-12-08T06:54:52.000Z",
            windowDurationMins: 10080,
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("uses the default instance's keyring when the profile has no token", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const script = [
          `[ "$(basename "$HOME")" = keyring-home ] || exit 9`,
          `[ -z "$AGY_ACP_FORCE_FILE_STORAGE$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" ] || exit 8`,
          `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
        ].join("\n");
        const keyring = yield* probeWith({ script, signedIn: false, useSystemKeyring: true });
        const isolated = yield* probeWith({ script, signedIn: false });

        expect(keyring.accountKind).toBe("personal");
        expect(keyring.limits.unavailable).toBeUndefined();
        expect(keyring.limits.windows).toHaveLength(2);
        expect(isolated.accountKind).toBeUndefined();
        expect(isolated.limits.unavailable).toMatchObject({
          reason: "unsupported",
          message: expect.stringContaining("Sign in"),
        });
      }).pipe(Effect.scoped),
    );

    it.effect("orders Gemini 5-hour ahead of weekly and omits Claude and GPT windows", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const payload = {
          ...USAGE_OUTPUT,
          command: {
            ...USAGE_OUTPUT.command,
            data: {
              groups: [
                {
                  name: "Claude and GPT models",
                  buckets: [
                    {
                      id: "3p-weekly",
                      name: "Weekly Limit Remaining",
                      window: "weekly",
                      remaining_fraction: 0.6,
                      reset_time: "2026-12-08T06:54:52Z",
                    },
                    {
                      id: "3p-5h",
                      name: "Five Hour Limit Remaining",
                      window: "5h",
                      remaining_fraction: 0.9,
                      reset_time: "2026-12-02T20:37:12Z",
                    },
                  ],
                },
                USAGE_OUTPUT.command.data.groups[0],
              ],
            },
          },
        };
        const result = yield* probeWith({
          script: `printf '%s' ${shellQuote(JSON.stringify(payload))}`,
        });
        expect(result.accountKind).toBe("personal");
        expect(result.limits.windows.map((window) => [window.id, window.label])).toEqual([
          ["gemini-5h", "Gemini Models · 5-hour"],
          ["gemini-weekly", "Gemini Models · Weekly"],
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("identifies Google Workspace accounts whose groups report no buckets", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const workspace = yield* probeWith({
          version: "1.6.0",
          script: `printf '%s' ${shellQuote(JSON.stringify(WORKSPACE_USAGE_OUTPUT))}`,
        });
        expect(workspace.accountKind).toBe("workspace");
        expect(workspace.limits.windows).toEqual([]);
        expect(workspace.limits.unavailable).toEqual({
          reason: "unsupported",
          message:
            "Your Google Workspace administrator manages this account's quota, so Google does not report limits for it.",
        });

        const structural = yield* probeWith({
          version: "1.6.0",
          script: `printf '%s' ${shellQuote(
            JSON.stringify({
              status: "SUCCESS",
              command: { name: "usage", data: { groups: [{ name: "Models", buckets: [] }] } },
            }),
          )}`,
        });
        expect(structural.accountKind).toBe("workspace");
        expect(structural.limits.unavailable?.reason).toBe("unsupported");

        const emptyGroups = yield* probeWith({
          version: "1.6.0",
          script: `printf '%s' ${shellQuote(
            JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }),
          )}`,
        });
        expect(emptyGroups.accountKind).toBeUndefined();
        expect(emptyGroups.limits.unavailable?.reason).toBe("probeFailed");
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "an account requiring Google verification",
        script: [
          "cat >&2 <<'EOF'",
          "Error: Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.",
          "",
          "Please verify your account in your browser to continue:",
          "https://accounts.google.com/v3/signin/continue?plt=abc&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini",
          "EOF",
          "exit 1",
        ].join("\n"),
        expected: {
          reason: "probeFailed",
          message: expect.stringContaining("Verify your Google account"),
          action: {
            label: "Verify account",
            url: "https://accounts.google.com/v3/signin/continue?plt=abc&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini",
          },
        },
      },
      {
        name: "an account verification notice with a non-Google URL",
        script: [
          "echo 'Error: Verify your account at https://evil.example.com/phish' >&2",
          "exit 1",
        ].join("\n"),
        expected: {
          reason: "probeFailed",
          message: expect.stringContaining("Verify your Google account"),
        },
        expectNoAction: true,
      },
      {
        name: "an ineligible account without verification",
        script:
          "echo 'Error: Eligibility check failed: Your current account is not eligible for Antigravity.' >&2; exit 1",
        expected: {
          reason: "probeFailed",
          message: expect.stringContaining("not eligible"),
        },
        expectNoAction: true,
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected, expectNoAction }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const result = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(result.accountKind).toBeUndefined();
        expect(result.limits.windows).toEqual([]);
        expect(result.limits.unavailable).toMatchObject(expected);
        if (expectNoAction) expect(result.limits.unavailable?.action).toBeUndefined();
      }).pipe(Effect.scoped),
    );
  });
});
