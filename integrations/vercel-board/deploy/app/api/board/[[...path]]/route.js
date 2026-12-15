import { board } from "@vercel/board";
import { settings } from "../../../../sync.mjs";

export const dynamic = "force-dynamic";
let instance;
function handle(request) {
  if (process.env.FACTORY_BOARD_ENABLED !== "true")
    return new Response(null, { status: 404 });
  instance ??= board(settings(process.env));
  return instance.fetch(request);
}

export { handle as GET, handle as POST };
