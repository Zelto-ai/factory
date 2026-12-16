import { createServer } from "node:http";
import { once } from "node:events";

// The real Pi agent and its streaming transport talk only to this loopback fixture.
export async function modelServer() {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/api/tags")
      return res.end(
        JSON.stringify({
          models: [
            { name: "tiny:latest" },
            { name: "large-cloud" },
            { name: "remote", remote_host: "example.org" },
          ],
        }),
      );
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const chat = request.messages[0].content.includes("Factory Chat");
    const answer = chat
      ? JSON.stringify({ answer: "Pi chat ready.", changes: [] })
      : "Pi draft for review";
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const text of [answer.slice(0, 5), answer.slice(5), ""]) {
      const choice = {
        index: 0,
        delta: { role: "assistant", content: text },
        finish_reason: text ? null : "stop",
      };
      res.write(
        "data: " +
          JSON.stringify({
            id: "response",
            model: request.model,
            choices: [choice],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    requests,
    port: String(server.address().port),
    close: () => server.close(),
  };
}
