#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Command, Flag } from "effect/cli";
import sharp from "sharp";

import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const BACKGROUND = "#171515";
const variants = [
  { folder: "dev", desktop: "blueprint", web: "blueprint" },
  { folder: "nightly", desktop: "nightly", web: "nightly" },
  { folder: "prod", desktop: "black", web: "t3-black" },
] as const;

const iconComposer = {
  fill: { solid: "display-p3:0.09020,0.08235,0.08235,1.00000" },
  groups: [
    {
      layers: [
        {
          "image-name": "t30-orange.svg",
          name: "T30 orange",
          glass: false,
          position: { scale: 2, "translation-in-points": [0, 0] },
        },
      ],
      shadow: { kind: "neutral", opacity: 0 },
      translucency: { enabled: false, value: 0 },
    },
  ],
  "supported-platforms": { circles: ["watchOS"], squares: "shared" },
};

const exportIcons = Effect.fn("exportT30Icons")(function* (check: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const art = yield* fs.readFile(path.join(root, "assets/t30/t30-orange.svg"));
  const sizes = [...WINDOWS_ICON_SIZES, 180, 192, 512, 1024];
  const render = (size: number) => sharp(art, { density: 144 }).resize(size, size);
  const [rasters, mac, ios] = yield* Effect.tryPromise(() =>
    Promise.all([
      Promise.all(sizes.map(async (size) => [size, await render(size).png().toBuffer()] as const)),
      render(824)
        .extend({ top: 100, bottom: 100, left: 100, right: 100, background: "transparent" })
        .png()
        .toBuffer(),
      render(1024).flatten({ background: BACKGROUND }).png().toBuffer(),
    ]),
  );
  const png = new Map<number, Buffer>(rasters);
  const icoSource = WINDOWS_ICON_SIZES.map((size) => ({ size, contents: png.get(size)! }));
  const ico = encodePngIco(icoSource);
  const favicon = encodePngIco(icoSource.filter(({ size }) => size <= 48));
  const webIcons = {
    "apple-touch-icon.png": png.get(180)!,
    "favicon-16x16.png": png.get(16)!,
    "favicon-32x32.png": png.get(32)!,
    "favicon.ico": favicon,
    "icon-192x192.png": png.get(192)!,
    "icon-512x512.png": png.get(512)!,
  };

  const outputs = new Map<string, Uint8Array>([
    ["assets/t30/windows.ico", ico],
    ["assets/prod/logo.svg", art],
    ["apps/docs/public/logo.svg", art],
    ["apps/docs/public/favicon.ico", favicon],
  ]);
  for (const [file, bytes] of Object.entries(webIcons)) {
    outputs.set("apps/web/public/" + file, bytes);
    if (file.startsWith("favicon") || file === "apple-touch-icon.png")
      outputs.set("apps/marketing/public/" + file, bytes);
  }
  for (const { folder, desktop, web } of variants) {
    const dir = "assets/" + folder + "/";
    outputs.set(dir + desktop + "-macos-1024.png", mac);
    outputs.set(dir + desktop + "-universal-1024.png", png.get(1024)!);
    outputs.set(dir + desktop + "-ios-1024.png", ios);
    outputs.set(dir + web + "-windows.ico", ico);
    outputs.set(dir + web + "-web-apple-touch-180.png", webIcons["apple-touch-icon.png"]);
    for (const file of [
      "favicon-16x16.png",
      "favicon-32x32.png",
      "favicon.ico",
      "icon-192x192.png",
      "icon-512x512.png",
    ] as const)
      outputs.set(dir + web + "-web-" + file, webIcons[file]);
  }
  for (const project of [
    ...variants.map(({ folder }) => "assets/" + folder + "/app-icon.icon"),
    "apps/mobile-nitro/ios/ReactNitro/AppIcon.icon",
  ]) {
    outputs.set(project + "/Assets/t30-orange.svg", art);
    outputs.set(project + "/icon.json", Buffer.from(JSON.stringify(iconComposer, null, 2) + "\n"));
  }

  const stale = yield* Effect.filter(outputs, ([file, bytes]) =>
    fs.readFile(path.join(root, file)).pipe(
      Effect.map((existing) => !Buffer.from(existing).equals(bytes)),
      Effect.orElseSucceed(() => true),
    ),
  );
  if (check) {
    if (stale.length > 0)
      return yield* Effect.fail(
        new Error("Regenerate T30 icons: " + stale.map(([file]) => file).join(", ")),
      );
  } else {
    for (const [file, bytes] of stale) {
      const destination = path.join(root, file);
      const directory = path.dirname(destination);
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const temporary = yield* fs.makeTempFileScoped({
            directory,
            prefix: ".t30-icon-",
            suffix: ".tmp",
          });
          yield* fs.writeFile(temporary, bytes);
          yield* fs.rename(temporary, destination);
        }),
      );
    }
  }
  yield* Console.log((check ? "Checked " : "Exported ") + outputs.size + " T30 icon assets.");
});

const command = Command.make(
  "export-t30-icons",
  { check: Flag.Boolean("check").pipe(Flag.withDefault(false)) },
  ({ check }) => exportIcons(check),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
