# iri theme for JetBrains IDEs

The JetBrains version is generated from the VS Code theme, so colours only ever change in `themes/iri-theme-color-theme.json`.

## Build

Needs Node 22 or newer, nothing else.

```
node jetbrains/build.mjs
```

That rewrites the files in `jetbrains/plugin` and packs them into `jetbrains/iri-theme-<version>.jar`. The version and change notes are at the top of `build.mjs`.

## What's in the plugin

- `themes/iri-theme.theme.json` colours the IDE. It builds on JetBrains' Islands Dark theme and mostly redefines the named colours Islands uses (tool window background, selection, accent and so on), so everything that uses them turns iri.
- `themes/iri-theme.xml` is the editor colour scheme: syntax, caret row, selection, search hits, diffs, console and terminal colours.
- `META-INF/plugin.xml` is the manifest, and `META-INF/pluginIcon.svg` is the sakura logo.

Islands arrived in 2025.3, so the plugin needs a 2025.3 or newer IDE.

## Try it

Settings → Plugins → the gear icon → Install Plugin from Disk, pick the jar, then choose iri theme under Settings → Appearance & Behavior → Appearance.

## Publish

Upload the jar at [plugins.jetbrains.com](https://plugins.jetbrains.com) with a JetBrains account. The first upload gets a manual review. For updates, bump `VERSION` and `CHANGE_NOTES` in `build.mjs`, rebuild, and upload the new jar.
