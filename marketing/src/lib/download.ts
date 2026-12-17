export function macLabel(lang: string) {
  return lang === "es"
    ? "macOS · Próximamente"
    : lang.startsWith("pt")
      ? "macOS · Em breve"
      : "macOS · Coming soon";
}
