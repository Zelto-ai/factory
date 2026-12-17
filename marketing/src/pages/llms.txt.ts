export function GET({ site }: { site: URL }) {
  const links = [
    ["Install", "download"],
    ["Documentation", "docs"],
    ["MCP and agent setup", "docs/agents"],
    ["Definition reference", "docs/spec"],
    ["SDK", "docs/sdk"],
    ["CLI and HTTP API", "docs/runtime"],
    ["Examples", "templates"],
    ["Integrations", "integrations"],
    ["Guides", "guides"],
  ];
  return new Response(
    "# Factory\n\n> Open-source software for running AI agent workflows locally. Channels pass work between agents and people. Channel reviews gate handoffs.\n\n" +
      links
        .map(([name, path]) => "- [" + name + "](" + new URL(path, site) + ")")
        .join("\n") +
      "\n- [Source](https://github.com/Zelto-ai/factory)\n",
  );
}
