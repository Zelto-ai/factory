import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
export default defineConfig({
  site: process.env.SITE_URL || "https://factory.zelto.ai",
  trailingSlash: "never",
  integrations: [sitemap()],
  vite: { server: { fs: { allow: [".."] } } },
});
