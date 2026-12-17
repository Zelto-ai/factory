// Verify the entire release set together. Never guess a download URL from a tag.
export function macDownload(release) {
  if (
    release?.draft ||
    release?.prerelease ||
    !/^v[0-9][\w.-]*$/.test(release?.tag_name)
  )
    return null;
  const base =
    "https://github.com/Zelto-ai/factory/releases/download/" +
    release.tag_name +
    "/Factory-Mac-arm64";
  if (
    ![".dmg", ".dmg.sha256", ".xml"].every((ext) =>
      release.assets?.some(
        (asset) =>
          asset.state === "uploaded" &&
          asset.size > 0 &&
          asset.browser_download_url === base + ext,
      ),
    )
  )
    return null;
  return base + ".dmg";
}
export async function latestMac() {
  try {
    const response = await fetch(
      "https://api.github.com/repos/Zelto-ai/factory/releases/latest",
      {
        signal: AbortSignal.timeout(5000),
        headers: { "User-Agent": "Factory-website-build" },
      },
    );
    if (response.ok) return macDownload(await response.json());
  } catch {
    // Local, offline docs builds still have working versioned CLI links.
  }
  console.warn(
    "Could not confirm current Mac release. Using the CLI download page.",
  );
  return null;
}
