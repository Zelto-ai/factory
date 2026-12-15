import { settings } from "./sync.mjs";

try {
  const { team, name, sync } = settings(process.env);
  console.log("Offline configuration check passed for %s / %s", team, name);
  for (const key of Object.keys(sync))
    console.log("/api/board/webhooks/" + key);
  console.log("Outbound Board channels:", process.env.BOARD_OUTBOUND || "none");
  console.log(
    "Deployment enabled:",
    process.env.FACTORY_BOARD_ENABLED === "true",
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
