import {
  defaultInstanceIdForDriver,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { piLaunchSessionDir } from "@t3tools/provider-pi/server/usage";

/** Variables that move a provider's history to another folder. */
export const USAGE_FOLDER_VARIABLES: ReadonlySet<string> = new Set([
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "HOME",
  "USERPROFILE",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "GROK_HOME",
  "OPENCODE_DATA_DIR",
  "XDG_DATA_HOME",
  "ANTIGRAVITY_DATA_DIR",
  "MUSE_HOME",
]);

function usageFolderConfig({ driver, config }: ProviderInstanceConfig) {
  const { homePath, setupMode, launchArgs } = (config ?? {}) as Record<string, unknown>;
  const sessionDir =
    driver === "pi" && typeof launchArgs === "string" ? piLaunchSessionDir(launchArgs) : undefined;
  return {
    ...(typeof homePath === "string" ? { homePath } : {}),
    ...(typeof setupMode === "string" ? { setupMode } : {}),
    ...(sessionDir === undefined
      ? {}
      : { launchArgs: `--session-dir ${JSON.stringify(sessionDir)}` }),
  };
}

/** Keeps what finds and names the usage of accounts `next` no longer has, without their sign-in. */
export function rememberRemovedInstances(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  const providerInstances: Record<string, ProviderInstanceConfig> = { ...next.providerInstances };
  const removedProviderInstances: typeof providerInstances = { ...next.removedProviderInstances };
  for (const [id, instance] of Object.entries(current.providerInstances)) {
    const { driver, displayName, usageAccess } = instance;
    if (Object.hasOwn(providerInstances, id) || usageAccess === undefined) continue;
    // A default account is only reset: it still runs, so it keeps its answer instead of a record.
    if (id === defaultInstanceIdForDriver(driver)) {
      providerInstances[id] = { driver, usageAccess };
      continue;
    }
    const environment = (instance.environment ?? []).filter(({ name }) =>
      USAGE_FOLDER_VARIABLES.has(name.toUpperCase()),
    );
    // A secret folder is deleted with the account, and without it another folder would be read.
    if (environment.some(({ sensitive }) => sensitive)) continue;
    removedProviderInstances[id] = {
      driver,
      ...(displayName === undefined ? {} : { displayName }),
      usageAccess,
      config: usageFolderConfig(instance),
      ...(environment.length === 0 ? {} : { environment }),
    };
  }
  for (const id of Object.keys(removedProviderInstances)) {
    if (Object.hasOwn(providerInstances, id)) delete removedProviderInstances[id];
  }
  return { ...next, providerInstances, removedProviderInstances };
}

/** Every account whose usage answer is known. Usage two accounts share counts for the first one. */
export const usageAccounts = ({
  providerInstances,
  removedProviderInstances,
}: Pick<
  ServerSettings,
  "providerInstances" | "removedProviderInstances"
>): ServerSettings["providerInstances"] => ({
  ...providerInstances,
  ...removedProviderInstances,
  ...providerInstances,
});
