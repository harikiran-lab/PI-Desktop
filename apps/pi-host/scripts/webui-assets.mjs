#!/usr/bin/env node
/**
 * Assemble the LAN WebUI page assets the headless Host serves, from the same
 * sources Desktop inlines: apps/desktop/resources/lan-webui plus the mascot
 * images, renamed to the paths the page requests. `logo.png` (the app logo,
 * 192 px from docs/public/readme/logo.png) is used by the headless sign-in screen.
 *
 * Usage: node scripts/webui-assets.mjs [outDir]   (default: dist-webui)
 */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktop = resolve(app, "../desktop");
const out = resolve(app, process.argv[2] ?? "dist-webui");

const files = [
  ...["index.html", "app.js", "locale.js", "kit.js", "markdown.js", "model-picker.js", "attachments.js", "rail.js", "compose.js", "settings.js", "settings-agents.js", "styles.css", "logo.png"]
    .map((name) => [join(desktop, "resources/lan-webui", name), name]),
  [join(desktop, "src/assets/home-mascot-dark.gif"), "mascot-dark.gif"],
  [join(desktop, "src/assets/home-mascot-light.gif"), "mascot-light.gif"],
  [join(desktop, "src/assets/home-mascot-still-dark.png"), "mascot-still-dark.png"],
  [join(desktop, "src/assets/home-mascot-still-light.png"), "mascot-still-light.png"],
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [source, name] of files) copyFileSync(source, join(out, name));
console.log(`webui assets ${out}`);
