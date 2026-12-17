import { existsSync, readFileSync, statSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";

const read = (file) => readFileSync(file, "utf8");
const site = new URL(process.env.SITE_URL || "https://factory.zelto.ai");
const urls = [...read("dist/sitemap-0.xml").matchAll(/<loc>(.*?)<\/loc>/g)].map(
  (m) => m[1],
);
assert(urls.length > 0);
assert(
  read("dist/robots.txt").includes(new URL("/sitemap-index.xml", site).href),
);
function resolve(url) {
  const file = join("dist", url.pathname);
  assert(existsSync(file), "Missing " + url);
  return statSync(file).isDirectory() ? join(file, "index.html") : file;
}
for (const url of urls) {
  assert.equal(new URL(url).origin, site.origin);
  const html = read(resolve(new URL(url)));
  assert(html.includes('rel="canonical" href="' + url + '"'), url);
  assert.equal(html.match(/<h1[ >]/g)?.length, 1, url);
  assert(html.includes('name="description" content="'), url);
  for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const target = new URL(href, url);
    if (target.origin !== site.origin) continue;
    const file = resolve(target);
    assert(existsSync(file), url + " links to missing file " + href);
    if (target.hash)
      assert(
        read(file).includes(
          'id="' + decodeURIComponent(target.hash.slice(1)) + '"',
        ),
        url + " links to missing anchor " + href,
      );
  }
}
for (const slug of ["content", "research", "support"]) {
  assert.equal(
    read("dist/templates/" + slug + "/factory.yaml"),
    read("../examples/" + slug + "/factory.yaml"),
  );
}
console.log(
  "Checked " + urls.length + " pages and three downloadable templates.",
);

import { macDownload } from "../src/lib/mac-release.mjs";
const base =
  "https://github.com/Zelto-ai/factory/releases/download/v1.0.0/Factory-Mac-arm64";
const release = {
  tag_name: "v1.0.0",
  assets: [".dmg", ".dmg.sha256", ".xml"].map((ext) => ({
    state: "uploaded",
    size: 1,
    browser_download_url: base + ext,
  })),
};
assert.equal(macDownload(release), base + ".dmg");
assert.equal(macDownload({ ...release, draft: true }), null);
assert.equal(
  macDownload({ ...release, assets: release.assets.slice(0, 2) }),
  null,
);
assert.equal(macDownload({ ...release, tag_name: "v2.0.0" }), null);

for (const [locale, label] of [
  ["", "Download for Mac"],
  ["es/", "Descargar para Mac"],
  ["pt-br/", "Baixar para Mac"],
]) {
  const html = read("dist/" + locale + "index.html");
  const buttons = [
    ...html.matchAll(/<a [^>]*class="site-btn mac-download"[^>]*>(.*?)<\/a>/gs),
  ];
  assert.equal(buttons.length, 2);
  for (const [link, text] of buttons) {
    assert(text.includes(label));
    assert.match(
      link,
      /href="https:\/\/github.com\/Zelto-ai\/factory\/releases\/download\/[^"]+\/(Factory-Mac-arm64\.dmg|factory-[^"]+-aarch64-apple-darwin\.tar\.gz)"/,
    );
  }
}
