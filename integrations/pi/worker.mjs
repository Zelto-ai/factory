// One fresh Pi agent per turn. The host chooses the backend and sends credentials
// over a private pipe. No project discovery, extensions, session files or tools.
import { Agent } from "@earendil-works/pi-agent-core";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { readFileSync } from "node:fs";

async function run({ model: id, systemPrompt, input, key, port }) {
  const baseUrl = key
    ? "https://openrouter.ai/api/v1"
    : `http://127.0.0.1:${port}/v1`;
  const model = {
    id,
    name: id,
    api: "openai-completions",
    provider: key ? "openrouter" : "ollama",
    baseUrl,
    reasoning: false,
    input: ["text"],
    contextWindow: 32768,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: "max_tokens",
    },
  };
  let requested = false;
  const agent = new Agent({
    initialState: { model, systemPrompt, tools: [] },
    getApiKey: () => key || "ollama",
    streamFn: (model, context, options) =>
      streamSimple(model, context, {
        ...options,
        maxRetries: 0,
        fetch: (url, init) => {
          if (requested || String(url) !== baseUrl + "/chat/completions")
            throw new Error();
          requested = true;
          return fetch(url, { ...init, redirect: "error" });
        },
      }),
  });
  await agent.prompt(input);
  const result = agent.state.messages.at(-1);
  if (
    result?.role !== "assistant" ||
    result.stopReason !== "stop" ||
    agent.state.errorMessage
  )
    throw new Error();
  const text = result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("")
    .trim();
  if (!text || (key && text.includes(key))) throw new Error();
  process.stdout.write(text);
}

if (process.argv[2] !== "--check") {
  try {
    await run(JSON.parse(readFileSync(0, "utf8")));
  } catch {
    // Provider errors can contain sensitive headers or task data.
    process.exitCode = 1;
  }
}
