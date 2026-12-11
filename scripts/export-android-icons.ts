#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

const BACKGROUND = "#171515";
const ADAPTIVE_CANVAS = 432;
const ART_SIZE = 264;
const INSET = (ADAPTIVE_CANVAS - ART_SIZE) / 2;

class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { cause: Schema.Defect() },
) {}

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const art = yield* fs.readFileString(path.join(root, "assets/t30/t30-orange.svg"));
  const letters = /<g id="letters">([\s\S]*?)<\/g>/.exec(art)?.[1];
  if (!letters) return yield* new AndroidIconRenderError({ cause: "T30 artwork has no letters." });

  const glyphSvg = (viewBox: string, color: string) =>
    `<svg width="128" height="128" viewBox="${viewBox}" xmlns="http://www.w3.org/2000/svg"><g fill="${color}">${letters}</g></svg>`;
  const [foreground, background, mark, notification] = yield* Effect.tryPromise({
    try: () =>
      Promise.all([
        // Keep the whole tile inside Android's 72dp safe area on a 108dp canvas.
        sharp(Buffer.from(art))
          .resize(ART_SIZE, ART_SIZE)
          .extend({
            top: INSET,
            bottom: INSET,
            left: INSET,
            right: INSET,
            background: "transparent",
          })
          .png()
          .toBuffer(),
        sharp({
          create: {
            width: ADAPTIVE_CANVAS,
            height: ADAPTIVE_CANVAS,
            channels: 3,
            background: BACKGROUND,
          },
        })
          .png()
          .toBuffer(),
        sharp(Buffer.from(glyphSvg("-44 -44 216 216", "white")))
          .resize(ADAPTIVE_CANVAS, ADAPTIVE_CANVAS)
          .png()
          .toBuffer(),
        sharp(Buffer.from(glyphSvg("6 6 116 116", "white")))
          .resize(96, 96)
          .png()
          .toBuffer(),
      ]),
    catch: (cause) => new AndroidIconRenderError({ cause }),
  });

  const mobile = "apps/mobile/assets";
  const nitroAndroid = "apps/mobile-nitro/android/app/src/main/res";
  for (const [output, bytes] of [
    [`${mobile}/android-icon-foreground.png`, foreground],
    [`${mobile}/android-icon-background-dev.png`, background],
    [`${mobile}/android-icon-background-nightly.png`, background],
    [`${mobile}/android-icon-mark.png`, mark],
    [`${mobile}/android-notification-icon.png`, notification],
    [`${nitroAndroid}/drawable-nodpi/ic_launcher_foreground.png`, foreground],
  ] as const) {
    yield* fs.writeFile(path.join(root, output), bytes);
  }

  // Status bars and tinted widgets require the single-color lettering.
  const androidPaths = [...letters.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)]
    .map(
      ([, data]) =>
        `  <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="${data}" />`,
    )
    .join("\n");
  const vector = `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="128" android:viewportHeight="128">\n${androidPaths}\n</vector>\n`;
  for (const output of [
    "apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml",
    `${nitroAndroid}/drawable/agent_activity_mark.xml`,
  ]) {
    yield* fs.writeFileString(path.join(root, output), vector);
  }
  const widgetMark = glyphSvg("7 7 114 114", "black") + "\n";
  for (const output of [
    `${mobile}/widget/T3Mark.svg`,
    "apps/mobile-nitro/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg",
  ]) {
    yield* fs.writeFileString(path.join(root, output), widgetMark);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
