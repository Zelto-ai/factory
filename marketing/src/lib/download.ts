import { latestMac } from "./mac-release.mjs";
export const macUrl = await latestMac();
export const version = "v0.1.0-preview.2";
export const releases = "https://github.com/Zelto-ai/factory/releases";
export const cliUrl = (target: string) =>
  releases +
  "/download/" +
  version +
  "/factory-" +
  version +
  "-" +
  target +
  ".tar.gz";
export const primaryDownload = macUrl || cliUrl("aarch64-apple-darwin");
export function macLabel(lang: string) {
  return lang === "es"
    ? "Descargar para macOS"
    : lang.startsWith("pt")
      ? "Baixar para macOS"
      : "Download for macOS";
}
