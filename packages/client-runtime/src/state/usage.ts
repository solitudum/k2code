import type {
  ChatAttachment,
  EnvironmentId,
  UsageLimitNotice,
  UsageModelFilter,
  UsageSummaryInput,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { createEnvironmentPresentationAtoms } from "./presentation.ts";
import { executeAtomQuery, runAtomCommand, squashAtomCommandFailure } from "./runtime.ts";
import type { createServerEnvironmentAtoms } from "./server.ts";

const isEnvironmentRpcUnavailable = Schema.is(EnvironmentRpcUnavailableError);

/** The Usage tab asks each environment with that environment's configured model filter. */
export function usageSummaryInput(
  input: UsageSummaryInput,
  modelFilter: UsageModelFilter | undefined,
): UsageSummaryInput {
  return modelFilter === undefined ? input : { ...input, modelFilter };
}

/** The server's reason a reset credit could not be used, or a generic line when it gave none. */
export function resetCreditFailureText(
  result: { readonly cause: Cause.Cause<unknown> },
  resolve: M = mFallback,
): string {
  // Squashing an interrupt-only cause invents Effect's own "All fibers interrupted" text.
  const failed = Cause.hasFails(result.cause) || Cause.hasDies(result.cause);
  return (
    (failed ? errorDisplayMessage(squashAtomCommandFailure(result), resolve) : null) ??
    resolve(msg("Could not use the reset credit."))
  );
}

/** One key per environment selection; JSON keeps an id containing a comma whole. */
export function environmentIdsKey(environmentIds: Iterable<EnvironmentId>): string {
  const sorted = [...environmentIds].sort();
  return sorted.length === 0 ? "" : JSON.stringify(sorted);
}

const limitsRefreshAfter = new Map<EnvironmentId, number>();
const limitsRefreshes = new Map<
  EnvironmentId,
  { readonly done: Promise<unknown>; readonly automatic: boolean }
>();

export async function refreshUsageLimits<A>(
  environmentId: EnvironmentId,
  refresh: () => Promise<A>,
  automatic = false,
): Promise<A | undefined> {
  const pending = limitsRefreshes.get(environmentId);
  if (pending !== undefined && (automatic || !pending.automatic)) {
    return automatic ? undefined : ((await pending.done) as A);
  }
  const refreshAfter = limitsRefreshAfter.get(environmentId) ?? 0;
  // @effect-diagnostics-next-line globalDate:off
  if (automatic && Date.now() < refreshAfter) return;
  // A manual refresh asks providers to read again, so it runs after an automatic one, not with it.
  const entry = {
    done: (pending?.done.catch(() => undefined) ?? Promise.resolve()).then(refresh),
    automatic,
  };
  limitsRefreshes.set(environmentId, entry);
  try {
    return await entry.done;
  } finally {
    if (limitsRefreshes.get(environmentId) === entry) limitsRefreshes.delete(environmentId);
    // @effect-diagnostics-next-line globalDate:off
    limitsRefreshAfter.set(environmentId, Date.now() + 5 * 60_000);
  }
}

export async function refreshUsage({
  registry,
  server,
  presentations,
  environmentIds,
  input,
}: {
  registry: AtomRegistry.AtomRegistry;
  server: Pick<
    ReturnType<typeof createServerEnvironmentAtoms>,
    "usageSummary" | "refreshUsageRates" | "usageModelFilterAtom"
  >;
  presentations: Pick<ReturnType<typeof createEnvironmentPresentationAtoms>, "presentationAtom">;
  environmentIds: readonly EnvironmentId[];
  input: UsageSummaryInput;
}): Promise<void> {
  await Promise.all(
    environmentIds.map(async (environmentId) => {
      const query = server.usageSummary({
        environmentId,
        input: usageSummaryInput(input, registry.get(server.usageModelFilterAtom(environmentId))),
      });
      const presentation = presentations.presentationAtom(environmentId);
      const controller = new AbortController();
      const abortWhenDisconnected = () => {
        if (registry.get(presentation)?.connection.phase !== "connected") controller.abort();
      };
      const unsubscribe = registry.subscribe(presentation, abortWhenDisconnected);
      abortWhenDisconnected();
      try {
        const ratesResult = await runAtomCommand(
          registry,
          server.refreshUsageRates,
          { environmentId, input: {} },
          { reportFailure: false },
        );
        const sessionUnavailable =
          ratesResult._tag === "Failure" &&
          isEnvironmentRpcUnavailable(squashAtomCommandFailure(ratesResult));
        registry.refresh(query);
        if (sessionUnavailable || controller.signal.aborted) return;
        await executeAtomQuery(registry, query, {
          reportFailure: false,
          signal: controller.signal,
        });
      } finally {
        unsubscribe();
      }
    }),
  );
}

export function usageLimitCopy(notice: UsageLimitNotice, resolve: M, resetTime?: string) {
  const { name, role, kind } = notice;
  const stopped = kind === "limit";
  const title =
    role === "reviewer"
      ? stopped
        ? resolve(msg`Reviewer ${{ name }} reached its usage limit`)
        : resolve(msg`Reviewer ${{ name }} has 5% or less of its quota left`)
      : stopped
        ? resolve(msg`${{ name }} reached its usage limit`)
        : resolve(msg`${{ name }} has 5% or less of its quota left`);
  return {
    title,
    reset: resetTime ? resolve(msg`Quota resets at ${{ resetTime }}.`) : null,
    open: resolve(msg("Open task")),
    report: resolve(msg("Progress report")),
    copy: resolve(msg("Copy report")),
    loading: resolve(msg("Loading report…")),
    error: resolve(msg("Could not load the report. Reopen it to try again.")),
  };
}

// The card already shows the file's title and status lines, and its sections read better as
// bold labels than as headings at the card's size.
export function usageReportBody(report: string) {
  const start = report.search(/^## /m);
  return (start === -1 ? report : report.slice(start)).replace(/^## (.+)$/gm, "**$1**");
}

export function usageReportResource(file: ChatAttachment | undefined) {
  return file?.type === "file" && file.mimeType === "text/markdown"
    ? {
        _tag: "attachment" as const,
        attachmentId: file.id,
        fileName: file.name,
        mimeType: file.mimeType,
        disposition: "inline" as const,
      }
    : null;
}

const idle = Atom.make(AsyncResult.initial<string, "unavailable">());
const reportText = Atom.family((url: string) =>
  Atom.make(
    HttpClient.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.mapError(() => "unavailable" as const),
      Effect.provide(FetchHttpClient.layer),
    ),
  ).pipe(Atom.withLabel("usage-limit-report"), Atom.setIdleTTL(0)),
);

export function usageReportAtom(
  asset:
    | { readonly _tag: "Success"; readonly url: string }
    | { readonly _tag: "Loading" | "Failure" },
) {
  return asset._tag === "Success" ? reportText(asset.url) : idle;
}
