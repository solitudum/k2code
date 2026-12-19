import * as NodeTimersPromises from "node:timers/promises";

import { createAscJwt } from "./asc-next-build-number.mjs";

const base = new URL(process.env.ASC_API_BASE_URL || "https://api.appstoreconnect.apple.com");
const pollIntervalMs = positiveMs("ASC_POLL_INTERVAL_MS", 30_000);
const processingTimeoutMs = positiveMs("ASC_PROCESSING_TIMEOUT_MS", 45 * 60_000);
const retryTimeoutMs = positiveMs("ASC_RETRY_TIMEOUT_MS", 15 * 60_000);

const REVIEW_PENDING_STATES = new Set(["WAITING_FOR_BETA_REVIEW", "IN_BETA_REVIEW"]);
const REVIEW_DONE_STATES = new Set(["BETA_APPROVED", "READY_FOR_BETA_TESTING", "IN_BETA_TESTING"]);

function positiveMs(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

function endpoint(resource, filters = {}) {
  const url = new URL(`/v1/${resource}`, base);
  for (const [name, value] of Object.entries(filters)) {
    url.searchParams.set(`filter[${name}]`, value);
  }
  return url;
}

async function request(url, { method, body, signal } = {}) {
  if (url.origin !== base.origin) {
    throw new Error("Unexpected App Store Connect pagination origin.");
  }
  // A build can take longer to process than the lifetime of an App Store Connect token.
  const token = createAscJwt({
    keyId: process.env.APPLE_API_KEY_ID,
    issuerId: process.env.APPLE_API_ISSUER,
    privateKeyPem: process.env.APPLE_API_KEY,
  });
  const response = await fetch(url, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (response.ok) return text ? JSON.parse(text) : null;

  let message = response.statusText;
  try {
    const { errors } = JSON.parse(text);
    if (Array.isArray(errors)) {
      message = errors
        .flatMap(({ title, detail }) => [title, detail])
        .filter(Boolean)
        .join(" — ");
    }
  } catch {
    // Only log structured API errors, never an untrusted response body.
  }
  throw Object.assign(
    new Error(
      `App Store Connect HTTP ${response.status}: ${message.replaceAll(token, "[redacted]")}`,
    ),
    { status: response.status },
  );
}

// App Store Connect can list a build as VALID while follow-up endpoints still answer 404 for it.
async function retry404(action, label) {
  const deadline = Date.now() + retryTimeoutMs;
  while (true) {
    try {
      return await action();
    } catch (error) {
      const remaining = deadline - Date.now();
      if (error.status !== 404 || remaining <= 0) throw error;
      const waitMs = Math.min(pollIntervalMs, remaining);
      console.log(
        `${label} not accepted yet, retrying in ${Math.max(1, Math.round(waitMs / 1000))} seconds.`,
      );
      await NodeTimersPromises.setTimeout(waitMs);
    }
  }
}

function findBetaDetail(build, included) {
  if (!build || !Array.isArray(included)) return null;
  const detailId = build.relationships?.buildBetaDetail?.data?.id;
  return (
    included.find(
      (item) => item?.type === "buildBetaDetails" && (!detailId || item.id === detailId),
    ) ?? null
  );
}

async function waitForBuild(app, version, buildNumber) {
  const url = endpoint("builds", {
    app,
    version: buildNumber,
    "preReleaseVersion.version": version,
    "preReleaseVersion.platform": "IOS",
  });
  url.searchParams.set("include", "buildBetaDetail");
  const label = `TestFlight ${version} (${buildNumber})`;
  const signal = AbortSignal.timeout(processingTimeoutMs);
  try {
    while (true) {
      const response = await request(url, { signal });
      const build = response?.data?.[0];
      const state = build?.attributes.processingState;
      const detail = findBetaDetail(build, response?.included);
      const internalState = detail?.attributes?.internalBuildState;
      const externalState = detail?.attributes?.externalBuildState;
      const betaDetailProcessing =
        state === "VALID" && (internalState === "PROCESSING" || externalState === "PROCESSING");
      console.log(
        betaDetailProcessing
          ? `${label}: ${state} (waiting for beta detail processing)`
          : `${label}: ${state ?? "not visible yet"}`,
      );
      if (state === "FAILED" || state === "INVALID") {
        throw new Error(`${label} processing ended with ${state}.`);
      }
      if (state === "VALID" && !betaDetailProcessing) return build.id;
      await NodeTimersPromises.setTimeout(pollIntervalMs, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Timed out after 45 minutes waiting for ${label}.`, { cause: error });
    }
    throw error;
  }
}

async function fetchGroups(app, name) {
  let url = endpoint("betaGroups", { app });
  const groups = [];
  while (url) {
    const { data, links } = await request(url);
    for (const group of data) {
      if (!name || group.attributes.name === name) groups.push(group);
    }
    url = links?.next ? new URL(links.next, url) : null;
  }
  if (!groups.length) {
    throw new Error(name ? `TestFlight group "${name}" not found.` : "No TestFlight groups found.");
  }
  // Internal groups go first so team testers still receive the build if external review fails.
  groups.sort(
    (a, b) =>
      Number(Boolean(b.attributes.isInternalGroup)) - Number(Boolean(a.attributes.isInternalGroup)),
  );
  return groups;
}

async function isBuildInGroup(buildId, groupId) {
  const url = new URL(`/v1/builds/${buildId}`, base);
  url.searchParams.set("include", "betaGroups");
  url.searchParams.set("limit[betaGroups]", "50");
  const response = await request(url);
  if (
    Array.isArray(response?.included) &&
    response.included.some((item) => item?.type === "betaGroups" && item.id === groupId)
  ) {
    return true;
  }
  let page = response?.data?.relationships?.betaGroups;
  let pageUrl = url;
  while (page) {
    if (Array.isArray(page.data) && page.data.some((item) => item.id === groupId)) return true;
    if (!page.links?.next) return false;
    pageUrl = new URL(page.links.next, pageUrl);
    page = await request(pageUrl);
  }
  return false;
}

async function addBuild(group, buildId, label) {
  const name = group.attributes.name;
  if (group.attributes.isInternalGroup && group.attributes.hasAccessToAllBuilds) {
    console.log(`${name}: receives every build automatically, skipped ${label}.`);
    return;
  }
  const url = new URL(`/v1/betaGroups/${group.id}/relationships/builds`, base);
  const result = await retry404(async () => {
    try {
      await request(url, { body: { data: [{ type: "builds", id: buildId }] } });
      return "Added";
    } catch (error) {
      if (/already (?:been )?added/i.test(error.message)) return "Already added";
      if (error.status === 409 && (await isBuildInGroup(buildId, group.id))) {
        return "Already added";
      }
      throw error;
    }
  }, `${name}: ${label}`);
  console.log(`${name}: ${result} ${label}.`);
}

function sanitizeWhatsNew(text) {
  // Apple rejects "<" in TestFlight release notes and enforces a 4000-byte limit.
  const cleaned = text.replaceAll("<", "").trim();
  if (Buffer.byteLength(cleaned, "utf8") <= 4000) return cleaned;
  let out = "";
  let bytes = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > 3997) break;
    out += ch;
    bytes += chBytes;
  }
  return `${out}...`;
}

async function fetchBuildLocalizations(buildId, label) {
  let url = new URL(`/v1/builds/${buildId}/betaBuildLocalizations`, base);
  const localizations = [];
  while (url) {
    const page = await retry404(() => request(url), `Beta build localizations for ${label}`);
    if (Array.isArray(page?.data)) localizations.push(...page.data);
    url = page?.links?.next ? new URL(page.links.next, url) : null;
  }
  return localizations;
}

async function ensureWhatsNew(buildId, app, version, buildNumber, requestedWhatsNew) {
  const label = `${version} (${buildNumber})`;
  const localizations = await fetchBuildLocalizations(buildId, label);
  const sanitizedRequested = requestedWhatsNew ? sanitizeWhatsNew(requestedWhatsNew) : "";
  const hasExistingNotes = localizations.some((loc) => loc.attributes?.whatsNew?.trim());
  if (!sanitizedRequested && hasExistingNotes) {
    console.log(`What to Test: Keeping existing notes for ${label}.`);
    return;
  }
  const whatsNew =
    sanitizedRequested || `Bug fixes and improvements in K2 Code ${version} (${buildNumber}).`;
  if (localizations.length > 0) {
    const targets = sanitizedRequested
      ? localizations
      : localizations.filter((loc) => !loc.attributes?.whatsNew?.trim());
    for (const loc of targets) {
      await retry404(
        () =>
          request(new URL(`/v1/betaBuildLocalizations/${loc.id}`, base), {
            method: "PATCH",
            body: {
              data: {
                type: "betaBuildLocalizations",
                id: loc.id,
                attributes: { whatsNew },
              },
            },
          }),
        `What to Test (${loc.attributes?.locale ?? loc.id}) for ${label}`,
      );
    }
    console.log(`What to Test: Updated ${targets.length} localization(s) for ${label}.`);
    return;
  }
  const locale = app.attributes?.primaryLocale || "en-US";
  await retry404(
    () =>
      request(new URL("/v1/betaBuildLocalizations", base), {
        method: "POST",
        body: {
          data: {
            type: "betaBuildLocalizations",
            attributes: { locale, whatsNew },
            relationships: {
              build: { data: { type: "builds", id: buildId } },
            },
          },
        },
      }),
    `What to Test (${locale}) for ${label}`,
  );
  console.log(`What to Test: Created ${locale} notes for ${label}.`);
}

async function fetchExternalBuildState(buildId, label) {
  const response = await retry404(
    () => request(new URL(`/v1/builds/${buildId}/buildBetaDetail`, base)),
    `Beta detail for ${label}`,
  );
  return response?.data?.attributes?.externalBuildState ?? null;
}

async function submitForBetaReview(buildId, label) {
  const deadline = Date.now() + retryTimeoutMs;
  let state = await fetchExternalBuildState(buildId, label);
  while (state === "PROCESSING") {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    console.log(`Beta App Review: ${label} still processing, waiting.`);
    await NodeTimersPromises.setTimeout(Math.min(pollIntervalMs, remaining));
    state = await fetchExternalBuildState(buildId, label);
  }

  if (REVIEW_PENDING_STATES.has(state)) {
    console.log(`Beta App Review: ${label} is already in review (${state}).`);
    return;
  }
  if (REVIEW_DONE_STATES.has(state)) {
    console.log(`Beta App Review: ${label} is already approved (${state}).`);
    return;
  }
  if (state !== "READY_FOR_BETA_SUBMISSION") {
    throw new Error(
      `Cannot submit ${label} for Beta App Review (external state: ${state ?? "unknown"}).`,
    );
  }

  try {
    const submission = await retry404(
      () =>
        request(new URL("/v1/betaAppReviewSubmissions", base), {
          method: "POST",
          body: {
            data: {
              type: "betaAppReviewSubmissions",
              relationships: {
                build: { data: { type: "builds", id: buildId } },
              },
            },
          },
        }),
      `Beta App Review submission for ${label}`,
    );
    const reviewState = submission?.data?.attributes?.betaReviewState;
    console.log(`Beta App Review: Submitted ${label}${reviewState ? ` (${reviewState})` : ""}.`);
  } catch (error) {
    if (error.status === 409) {
      const afterState = await fetchExternalBuildState(buildId, label);
      if (REVIEW_PENDING_STATES.has(afterState) || REVIEW_DONE_STATES.has(afterState)) {
        console.log(`Beta App Review: ${label} is already ${afterState}.`);
        return;
      }
    }
    throw error;
  }
}

async function main() {
  const bundleId = required("ASC_BUNDLE_ID");
  const version = required("T3CODE_MOBILE_VERSION");
  const buildNumber = required("T3CODE_MOBILE_BUILD_NUMBER");
  const requestedWhatsNew = process.env.TESTFLIGHT_WHATS_NEW?.trim() || "";
  const {
    data: [app],
  } = await request(endpoint("apps", { bundleId }));
  if (!app) throw new Error(`No App Store Connect app found for ${bundleId}.`);

  const buildId = await waitForBuild(app.id, version, buildNumber);
  const label = `${version} (${buildNumber})`;
  const groups = await fetchGroups(app.id, process.env.TESTFLIGHT_GROUP?.trim());
  const internalGroups = groups.filter((group) => group.attributes.isInternalGroup);
  const externalGroups = groups.filter((group) => !group.attributes.isInternalGroup);

  let failed = false;
  for (const group of internalGroups) {
    await addBuild(group, buildId, label).catch((error) => {
      console.error(`${group.attributes.name}: ${error.message}`);
      failed = true;
    });
  }

  if (externalGroups.length > 0) {
    await ensureWhatsNew(buildId, app, version, buildNumber, requestedWhatsNew).catch((error) => {
      console.error(`What to Test: ${error.message}`);
      failed = true;
    });

    let externalAdded = 0;
    for (const group of externalGroups) {
      try {
        await addBuild(group, buildId, label);
        externalAdded += 1;
      } catch (error) {
        console.error(`${group.attributes.name}: ${error.message}`);
        failed = true;
      }
    }

    if (externalAdded > 0) {
      await submitForBetaReview(buildId, label).catch((error) => {
        console.error(`Beta App Review: ${error.message}`);
        failed = true;
      });
    }
  }

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
