import type { ServerSettings } from "@t3tools/contracts/settings";
import { followLatestDefaultModels } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const followInputsKey = (settings: ServerSettings) =>
  JSON.stringify([
    settings.defaultModelSelection,
    settings.defaultModelFollowsLatest,
    settings.providerModelPreferences,
    Object.entries(settings.projectSettingsOverrides).map(([projectId, entry]) => [
      projectId,
      entry.defaultModelSelection,
      entry.defaultModelFollowsLatest,
    ]),
  ]);

/**
 * Saves the newest version of each default model that follows new versions. Rewriting the setting,
 * rather than resolving it on read, gives every client, workflow and agent launch the same model.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settingsService = yield* ServerSettingsModule.ServerSettingsService;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const settingsChanges = yield* settingsService.subscribeChanges;
    let seen = yield* settingsService.getSettings;
    const follow = Effect.gen(function* () {
      const providers = yield* registry.getProviders;
      const previous = seen;
      seen = yield* settingsService.getSettings;
      if (followLatestDefaultModels(seen, providers, previous) === seen) return;
      seen = yield* settingsService.followLatestDefaultModels(providers, previous);
    }).pipe(Effect.ignoreCause({ log: true }));

    yield* forkParked(
      Stream.runForEach(
        Stream.mergeAll(
          [
            Stream.make(undefined),
            registry.streamChanges.pipe(Stream.as(undefined)),
            // A write that changes nothing here, such as one a policy overrides, must not loop.
            settingsChanges.pipe(Stream.map(followInputsKey), Stream.changes, Stream.as(undefined)),
          ],
          { concurrency: "unbounded" },
        ),
        () => follow,
      ),
    );
  }),
);
