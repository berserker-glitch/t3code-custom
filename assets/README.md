# Brand icons

T30 uses the same orange artwork for every release channel. Edit [t30-orange.svg](t30/t30-orange.svg) to change the source.

Run `vp run icons:export` to regenerate the desktop icons, web favicons and install icons, and Apple Icon Composer projects. Run `vp run icons:check` to compare their checked in copies against the source. Both commands use Sharp and work across platforms. The macOS PNG keeps padding around the artwork for the Dock.

Run `vp run icons:export:android` to regenerate the Android launcher layers and the single color notification and widget marks for both mobile apps. The Android system mask keeps the full artwork by centering it inside the adaptive icon's safe area.
