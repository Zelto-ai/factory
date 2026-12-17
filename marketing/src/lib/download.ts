import { latestMac } from "./mac-release.mjs";
export const macUrl = await latestMac();
export function macLabel(lang: string) {
  return lang === "es"
    ? "Descargar para Mac"
    : lang.startsWith("pt")
      ? "Baixar para Mac"
      : "Download for Mac";
}
