import { DesktopShareImagesInputSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const shareImages = makeIpcMethod({
  channel: IpcChannels.SHARE_IMAGES_CHANNEL,
  payload: DesktopShareImagesInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.shareImages")(function* ({ images, position }) {
    const focused = yield* (yield* ElectronWindow.ElectronWindow).focusedMainOrFirst;
    if (Option.isNone(focused)) return;
    const window = focused.value;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // The app the user picks reads the files after the menu closes, so macOS clears them later.
    const directory = yield* fs.makeTempDirectory({ prefix: "k2-share-" });
    const filePaths = yield* Effect.forEach(images, ({ name, png }) => {
      const filePath = path.join(directory, name);
      return fs.writeFile(filePath, png).pipe(Effect.as(filePath));
    });
    // popup() takes window points; renderer CSS coordinates must account for page zoom.
    const zoom = window.webContents.getZoomFactor();
    yield* Effect.sync(() =>
      new Electron.ShareMenu({ filePaths }).popup({
        window,
        x: Math.floor(position.x * zoom),
        y: Math.floor(position.y * zoom),
      }),
    );
  }),
});
