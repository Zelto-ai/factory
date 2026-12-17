import sharp from "sharp";
import { readFileSync } from "node:fs";
export async function GET() {
  const logo = readFileSync(
    "../ui/public/assets/factory-dark.svg",
    "utf8",
  ).replace("<svg ", '<svg x="78" y="80" ');
  const art =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><defs><pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="#244b77"/></pattern></defs><rect width="1200" height="630" fill="#091d38"/><rect width="1200" height="630" fill="url(#grid)"/>' +
    logo +
    '<g font-family="Arial, sans-serif" font-size="83" font-weight="bold" fill="#fff"><text x="80" y="360">Build your team of</text><text x="80" y="465" fill="#9accff">AI agents.</text></g></svg>';
  return new Response(
    new Uint8Array(await sharp(Buffer.from(art)).png().toBuffer()),
    { headers: { "Content-Type": "image/png" } },
  );
}
