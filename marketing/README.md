# Factory website

Run from this directory in a full Factory checkout. Use Node.js 24 and npm.

~~~sh
npm ci
npm run dev
npm test
~~~

Astro generates static HTML from the product docs and example YAML. The home page demonstrates a simulated review in English, Spanish and Brazilian Portuguese. Guides, templates and downloads are in English. Edit the template gallery in `src/lib/templates.ts` and keep it limited to offline examples. Update the release tag, available targets and checksums on the download page when a release ships.

## Deploy

The production project is `factory-zelto-ai` in Vercel team `zeltoteam`. Only upload the generated static directory. No Vercel Git connection or runtime credentials are needed.

~~~sh
npm test &&
cp vercel.static.json dist/vercel.json &&
(cd dist && vercel link --yes --scope zeltoteam --project factory-zelto-ai && vercel deploy --prod --scope zeltoteam)
~~~

For a domain change, set `SITE_URL` to the new HTTPS origin when building. Verify canonicals and the sitemap on the destination before permanently redirecting every old path to its counterpart. Update Search Console and all published links.

The build checks the latest public GitHub Release for the Apple Silicon DMG, checksum and signed feed. The primary **Download for Mac** button links to the versioned Apple Silicon CLI archive until all three assets are available. Rebuild and deploy after publishing a release. If GitHub is unavailable, the site keeps the versioned CLI links.
