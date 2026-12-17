import * as NodeTimersPromises from "node:timers/promises";

import { createAscJwt } from "./asc-next-build-number.mjs";

const base = new URL(process.env.ASC_API_BASE_URL || "https://api.appstoreconnect.apple.com");

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

function endpoint(resource, filters) {
  const url = new URL(`/v1/${resource}`, base);
  for (const [name, value] of Object.entries(filters)) {
    url.searchParams.set(`filter[${name}]`, value);
  }
  return url;
}

async function request(url, { body, signal } = {}) {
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
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body && { "Content-Type": "application/json" }),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(60_000),
  });
  if (response.ok) return body ? "Added" : response.json();

  const text = await response.text();
  if (body && (response.status === 409 || /already (?:been )?added/i.test(text))) {
    return "Already added";
  }
  let message = response.statusText;
  try {
    const { errors } = JSON.parse(text);
    message = errors
      .flatMap(({ title, detail }) => [title, detail])
      .filter(Boolean)
      .join(" — ");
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

async function waitForBuild(app, version, buildNumber) {
  const url = endpoint("builds", {
    app,
    version: buildNumber,
    "preReleaseVersion.version": version,
    "preReleaseVersion.platform": "IOS",
  });
  const label = `TestFlight ${version} (${buildNumber})`;
  const signal = AbortSignal.timeout(45 * 60_000);
  try {
    while (true) {
      const {
        data: [build],
      } = await request(url, { signal });
      const state = build?.attributes.processingState;
      console.log(`${label}: ${state ?? "not visible yet"}`);
      if (state === "VALID") return build.id;
      if (state === "FAILED" || state === "INVALID") {
        throw new Error(`${label} processing ended with ${state}.`);
      }
      await NodeTimersPromises.setTimeout(30_000, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Timed out after 45 minutes waiting for ${label}.`, { cause: error });
    }
    throw error;
  }
}

async function internalGroups(app, name) {
  let url = endpoint("betaGroups", { app, isInternalGroup: "true" });
  const groups = [];
  while (url) {
    const { data, links } = await request(url);
    for (const group of data) {
      const { isInternalGroup, name: groupName } = group.attributes;
      if (isInternalGroup && (!name || groupName === name)) groups.push(group);
    }
    url = links?.next ? new URL(links.next, url) : null;
  }
  if (!groups.length) {
    throw new Error(
      name
        ? `Internal TestFlight group "${name}" not found.`
        : "No internal TestFlight groups found.",
    );
  }
  return groups;
}

// App Store Connect can list a build as VALID while beta groups still answer 404 for it.
async function addBuild(group, buildId, label) {
  const name = group.attributes.name;
  if (group.attributes.hasAccessToAllBuilds) {
    console.log(`${name}: receives every build automatically, skipped ${label}.`);
    return;
  }
  const url = new URL(`/v1/betaGroups/${group.id}/relationships/builds`, base);
  const deadline = Date.now() + 15 * 60_000;
  while (true) {
    try {
      const result = await request(url, { body: { data: [{ type: "builds", id: buildId }] } });
      console.log(`${name}: ${result} ${label}.`);
      return;
    } catch (error) {
      if (error.status !== 404 || Date.now() > deadline) throw error;
      console.log(`${name}: ${label} not accepted yet, retrying in 30 seconds.`);
      await NodeTimersPromises.setTimeout(30_000);
    }
  }
}

async function main() {
  const bundleId = required("ASC_BUNDLE_ID");
  const version = required("T3CODE_MOBILE_VERSION");
  const buildNumber = required("T3CODE_MOBILE_BUILD_NUMBER");
  const {
    data: [app],
  } = await request(endpoint("apps", { bundleId }));
  if (!app) throw new Error(`No App Store Connect app found for ${bundleId}.`);

  const buildId = await waitForBuild(app.id, version, buildNumber);
  const groups = await internalGroups(app.id, process.env.TESTFLIGHT_GROUP?.trim());
  let failed = false;
  for (const group of groups) {
    await addBuild(group, buildId, `${version} (${buildNumber})`).catch((error) => {
      console.error(`${group.attributes.name}: ${error.message}`);
      failed = true;
    });
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
