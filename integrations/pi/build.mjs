import { build } from "esbuild";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const { metafile } = await build({
  entryPoints: ["worker.mjs"],
  outfile: "dist/worker.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  metafile: true,
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const packages = new Set(
  Object.keys(metafile.outputs["dist/worker.mjs"].inputs)
    .map((name) => name.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1])
    .filter(Boolean),
);
let licenses = "";
for (const name of [...packages].sort()) {
  const dir = "node_modules/" + name + "/";
  const file = [
    "LICENSE",
    "LICENSE.md",
    "LICENSE.txt",
    "license",
    "License.txt",
  ].find((f) => existsSync(dir + f));
  if (name.startsWith("@earendil-works/pi-")) {
    licenses += name + "\n" + readFileSync("PI-LICENSE", "utf8") + "\n\n";
    continue;
  }
  if (!file) throw new Error("Missing license for " + name);
  licenses += name + "\n" + readFileSync(dir + file, "utf8") + "\n\n";
}
writeFileSync("dist/licenses.txt", licenses);
