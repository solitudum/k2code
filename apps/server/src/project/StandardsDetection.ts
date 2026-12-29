import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { StandardsError } from "@t3tools/contracts/standards";
import {
  type VerificationPreset,
  type VerificationCheck,
  type StandardsDetection,
  VerificationCheck as Check,
} from "@t3tools/contracts/verification";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Projects from "../orchestration-v2/ProjectStore.ts";
import * as Standards from "./ProjectStandardsService.ts";
import * as ProjectFile from "./T3ProjectFileLoader.ts";
import { storageError } from "./ProjectStandardsRepository.ts";

const catalog = {
  "TypeScript web": [
    "Preserve strict typing, accessible controls and existing component conventions.",
    ["typecheck", "lint", "test"],
    ["format:check", "build", "playwright", "accessibility", "bundle:check"],
  ],
  "Node service": [
    "Validate inputs, authorize on the server, redact secrets and bound timeouts.",
    ["lint", "test"],
    ["integration", "contract", "migration:check", "audit"],
  ],
  "Library/package": [
    "Preserve the public API, document breaking changes and follow semantic versioning.",
    ["test", "build"],
    ["exports:check", "pack:check", "consumer:test"],
  ],
  "Python service": [
    "Use the declared environment, typed boundaries and explicit exceptions.",
    ["ruff", "pytest"],
    ["format:check", "mypy", "integration", "migration:check"],
  ],
  Go: [
    "Propagate errors and cancellation and preserve interfaces.",
    ["test", "vet", "format:check"],
    ["race", "vuln", "bench"],
  ],
  Rust: [
    "Document unsafe code, preserve error context and avoid unnecessary panics.",
    ["format:check", "clippy", "test"],
    ["features", "audit", "bench"],
  ],
  "React Native": [
    "Preserve iOS and Android behavior, accessibility, navigation and lifecycle handling.",
    ["typecheck", "lint", "test"],
    ["build:ios", "build:android", "device:test", "performance"],
  ],
  Monorepo: [
    "Respect package ownership, shared contracts and dependency direction. Check affected packages and dependents.",
    ["typecheck", "lint", "test"],
    ["build", "integration", "boundaries"],
  ],
} as const satisfies Record<
  VerificationPreset,
  readonly [string, readonly string[], readonly string[]]
>;

const manifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      packageManager: Schema.optional(Schema.String),
      scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      dependencies: Schema.optional(Schema.Unknown),
      devDependencies: Schema.optional(Schema.Unknown),
      workspaces: Schema.optional(Schema.Unknown),
      exports: Schema.optional(Schema.Unknown),
    }),
  ),
);
const unsafe =
  /(?:^|[\s:=-])(?:watch\w*|fix|write|install|publish|deploy|--watch\w*|--fix|--write)(?:$|[\s:=])|(?:^|\s)vitest\s*$|--updateSnapshot/i;
const actionNames: Record<string, string[]> = {
  test: ["test:ci", "test:unit", "unit", "test"],
  typecheck: ["typecheck", "type-check", "check:types", "types"],
  "format:check": ["format:check", "fmt:check"],
  integration: ["test:integration", "integration"],
  playwright: ["test:e2e", "playwright"],
};
const conventions =
  "Do not weaken tests, bypass checks, commit credentials or make unrelated changes.";
const isCheck = Schema.is(Check);

export class StandardsDetector extends Context.Service<
  StandardsDetector,
  {
    readonly detect: (
      projectId: ProjectId,
      preset?: VerificationPreset,
    ) => Effect.Effect<StandardsDetection, StandardsError>;
  }
>()("t3/project/StandardsDetection/StandardsDetector") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* Projects.ProjectStoreV2;
  const standards = yield* Standards.ProjectStandardsService;
  const loader = yield* ProjectFile.T3ProjectFileLoader;
  return StandardsDetector.of({
    detect: Effect.fn("StandardsDetector.detect")(
      function* (projectId, chosen) {
        const project = yield* projects.get(projectId);
        if (Option.isNone(project)) return yield* new StandardsError({ reason: "invalid" });
        const root = yield* fs.realPath(project.value.workspaceRoot);
        const read = Effect.fn("StandardsDetector.manifest")(
          function* (file: string) {
            const name = yield* fs.realPath(path.join(root, file));
            if (!name.startsWith(root + path.sep)) return "";
            const info = yield* fs.stat(name);
            return info.type === "File" && Number(info.size) <= 256 * 1024
              ? yield* fs.readFileString(name)
              : "";
          },
          Effect.orElseSucceed(() => ""),
        );
        const exists = (file: string) =>
          fs.exists(path.join(root, file)).pipe(Effect.orElseSucceed(() => false));
        const [
          json,
          python,
          rust,
          go,
          goWork,
          makefile,
          workspace,
          ts,
          ci,
          pnpm,
          yarn,
          bun,
          bunBinary,
        ] = yield* Effect.all(
          [
            read("package.json"),
            read("pyproject.toml"),
            read("Cargo.toml"),
            read("go.mod"),
            read("go.work"),
            read("Makefile"),
            read("pnpm-workspace.yaml"),
            read("tsconfig.json"),
            read(".gitlab-ci.yml"),
            exists("pnpm-lock.yaml"),
            exists("yarn.lock"),
            exists("bun.lock"),
            exists("bun.lockb"),
          ],
          { concurrency: 4 },
        );
        const workflows = yield* fs
          .readDirectory(path.join(root, ".github/workflows"))
          .pipe(Effect.orElseSucceed(() => []));
        const files = yield* Effect.forEach(
          workflows
            .filter((f) => /\.ya?ml$/.test(f))
            .toSorted()
            .slice(0, 12),
          (file) => read(".github/workflows/" + file),
          { concurrency: 3 },
        );
        const commands = [ci, ...files]
          .flatMap((source) =>
            [
              ...source.matchAll(
                /^[ \t]*(?:-[ \t]*)?(?:run:[ \t]*|-[ \t]+)([a-z][\w./: -]+)[ \t]*$/gim,
              ),
            ].map((m) => m[1]!.trim()),
          )
          .filter((cmd) => !unsafe.test(cmd));
        const pkg = Option.getOrUndefined(manifest(json));
        const scripts = pkg?.scripts ?? {};
        const preset =
          chosen ??
          (pkg?.workspaces || workspace || scripts["check:changed"]
            ? "Monorepo"
            : /"react-native"\s*:/.test(json)
              ? "React Native"
              : rust
                ? "Rust"
                : go || goWork
                  ? "Go"
                  : python
                    ? "Python service"
                    : pkg?.exports
                      ? "Library/package"
                      : /"(?:react|vue|svelte|next)"\s*:/.test(json)
                        ? "TypeScript web"
                        : "Node service");
        const [rule, base, optional] = catalog[preset];
        const required: string[] = [...base];
        if (
          (preset === "Node service" || preset === "Library/package") &&
          (ts || json.includes('"typescript"'))
        )
          required.push("typecheck");
        const manager = pkg?.packageManager?.split("@")[0];
        const pm =
          manager && ["npm", "pnpm", "yarn", "bun"].includes(manager)
            ? manager
            : pnpm || workspace
              ? "pnpm"
              : yarn
                ? "yarn"
                : bun || bunBinary
                  ? "bun"
                  : "npm";
        const defaults: Record<string, string> =
          preset === "Go" && (go || goWork)
            ? {
                test: "go test ./...",
                vet: "go vet ./...",
                "format:check": 'test -z "$(gofmt -l .)"',
                race: "go test -race ./...",
                vuln: "govulncheck ./...",
                bench: "go test -bench=. ./...",
              }
            : preset === "Rust" && rust
              ? {
                  "format:check": "cargo fmt --check",
                  clippy: "cargo clippy -- -D warnings",
                  test: rust.includes("[workspace]") ? "cargo test --workspace" : "cargo test",
                  features: "cargo test --all-features",
                  audit: "cargo audit",
                  bench: "cargo bench",
                }
              : preset === "Python service" && python
                ? {
                    ruff: "ruff check .",
                    pytest: "python -m pytest",
                    "format:check": "ruff format --check .",
                    mypy: python.includes("pyright") ? "pyright" : "mypy .",
                  }
                : {};
        const approved = (yield* standards.get(projectId)).verification?.checks ?? [];
        const projectFile = (yield* read("t3.json"))
          ? Option.getOrUndefined(yield* loader.load(root))
          : undefined;
        const actions = [...project.value.scripts, ...(projectFile?.scripts ?? [])];
        const makeTargets = new Set([...makefile.matchAll(/^([\w-]+)\s*:/gm)].map((m) => m[1]));
        function resolve(name: string): string {
          const names = actionNames[name] ?? [name];
          const match = actions.find(
            (a) => names.includes(a.name.toLowerCase()) && !unsafe.test(a.command),
          );
          if (match) return match.command;
          const fromCi = commands.find((cmd) =>
            names.some(
              (n) =>
                cmd === defaults[n] ||
                (["npm", "yarn", "pnpm", "bun", "vp", "make"].includes(cmd.split(" ")[0]!) &&
                  [1, 2].some(
                    (i) => cmd.split(" ")[i] === n && (!scripts[n] || !unsafe.test(scripts[n])),
                  )),
            ),
          );
          if (fromCi) return fromCi;
          for (const n of names) {
            if (scripts[n] && !unsafe.test(scripts[n]))
              return n === "check:changed" && scripts[n].includes("scripts/check-changed.ts")
                ? "vp run check:changed"
                : pm + " run " + n;
            if (makeTargets.has(n)) return "make " + n;
          }
          return defaults[name] ?? "";
        }
        const combined = ["check:changed", "verify", "check"].find((n) => resolve(n));
        const names =
          combined && (preset === "Monorepo" || required.every((n) => !resolve(n)))
            ? [combined]
            : required;
        const checks: VerificationCheck[] = [...approved];
        for (const name of [...names, ...optional]) {
          if (checks.some((c) => c.name.toLowerCase() === name)) continue;
          const command = resolve(name);
          const mandatory = names.includes(name);
          const check: VerificationCheck = {
            name,
            command,
            cwd: ".",
            phase: mandatory && name !== "build" ? "fast" : "expensive",
            required: mandatory,
            timeoutSeconds: 300,
          };
          if (checks.length < 24 && isCheck(check) && (mandatory || command)) checks.push(check);
        }
        return { preset, checks, instruction: rule + " " + conventions };
      },
      Effect.catchTags({
        T3ProjectFileLoadError: (e) => Effect.fail(storageError(e)),
        PlatformError: (e) => Effect.fail(storageError(e)),
        ProjectStoreV2Error: (e) => Effect.fail(storageError(e)),
      }),
    ),
  });
});
export const layer = Layer.effect(StandardsDetector, make).pipe(Layer.provide(ProjectFile.layer));
