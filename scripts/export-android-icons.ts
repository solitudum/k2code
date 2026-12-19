#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp, { type Sharp } from "sharp";

import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";

const ADAPTIVE_CANVAS = 432;
// Inset the full Composer layer by 18dp on the 108dp canvas to keep the mark inside the circular mask.
const INSET = 72;

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const render = (layer: string, image: () => Sharp) =>
  Effect.tryPromise({
    try: () => image().png({ compressionLevel: 9 }).toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

export const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const source = yield* fs.readFile(
    path.join(
      repositoryRoot,
      BRAND_ASSET_PATHS.productionIconComposerProject,
      "Assets",
      "mark.svg",
    ),
  );
  const foreground = yield* render("foreground", () =>
    sharp(source)
      .resize(ADAPTIVE_CANVAS - 2 * INSET)
      .extend({
        top: INSET,
        bottom: INSET,
        left: INSET,
        right: INSET,
        background: "transparent",
      }),
  );
  const background = yield* render("background", () =>
    sharp({
      create: { width: ADAPTIVE_CANVAS, height: ADAPTIVE_CANVAS, channels: 4, background: "black" },
    }),
  );
  const notification = yield* render("notification", () => sharp(source).resize(96));
  const outputs = [
    ["mobile/assets/android-icon-foreground.png", foreground],
    ["mobile/assets/android-icon-mark.png", foreground],
    ["mobile/assets/android-icon-background-dev.png", background],
    ["mobile/assets/android-icon-background-nightly.png", background],
    ["mobile/assets/android-notification-icon.png", notification],
    ["mobile-nitro/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png", foreground],
  ] as const;
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, "apps", name), contents);
    yield* Console.log(`wrote apps/${name}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
