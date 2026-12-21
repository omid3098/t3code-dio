import { access, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = resolve(root, "dist", "chrome");
const fontCss = (await readFile(join(root, "runtime/fonts/vazirmatn.css"), "utf8"))
  .replace("/t3dio/fonts/", "chrome-extension://__MSG_@@extension_id__/fonts/");
const files = [
  ["browser/manifest.json", "manifest.json"],
  ["browser/background.js", "background.js"],
  ["browser/icons", "icons"],
  ["runtime/focus/core.js", "focus/core.js"],
  ["runtime/focus/sidebar-state.js", "focus/sidebar-state.js"],
  ["runtime/focus/sidebar.js", "focus/sidebar.js"],
  ["runtime/focus/sidebar.css", "focus/sidebar.css"],
  ["runtime/focus/timeline-key.js", "focus/timeline-key.js"],
  ["runtime/focus/focus.js", "focus/focus.js"],
  ["runtime/focus/focus.css", "focus/focus.css"],
  ["runtime/fonts/Vazirmatn.woff2", "fonts/Vazirmatn.woff2"],
  ["runtime/fonts/OFL.txt", "fonts/OFL.txt"],
  ["LICENSE", "LICENSE"],
];

await Promise.all(files.map(([source]) => access(join(root, source))));
for (const [source, destination] of files) {
  const file = join(target, destination);
  await mkdir(dirname(file), { recursive: true });
  await cp(join(root, source), file, { recursive: true });
}
await writeFile(join(target, "fonts/vazirmatn.css"), fontCss);
console.log("Built Chrome extension in dist/chrome");
