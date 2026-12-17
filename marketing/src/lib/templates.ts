import { parse } from "yaml";

type Board = { id: string; name: string; review?: boolean };
type Agent = {
  id: string;
  name: string;
  provider: string;
  instructions: string;
  watches?: string[];
  outputs?: string[];
  triggers?: { enabled: boolean }[];
};
type Workspace = {
  id: string;
  name: string;
  boards: Board[];
  factories: { name: string; agents: Agent[] }[];
};

const examples = import.meta.glob("../../../examples/*/factory.yaml", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

// Explicit opt-in keeps examples with live providers out of the offline gallery.
const gallery = [
  {
    slug: "content",
    category: "Content creation",
    title: "From notes to a video script",
    description:
      "Turn source notes into an editorial brief and a 30-second video script. Review the hook, facts and final wording before you record.",
    sample:
      "Our team shortened launch planning from an hour to 15 minutes by collecting questions in advance.",
    start: "Add a task to Topics in the Research factory.",
    result:
      "Edit and approve the brief on Approved briefs. The Scriptwriter receives your edited text. Read the script aloud and approve it on Ready to record. Nothing gets published.",
  },
  {
    slug: "support",
    category: "Customer support",
    title: "From a bug report to an engineering spec",
    description:
      "Give engineering a clear, reviewed specification for each support ticket. Trace a simulated fix back to the customer’s original report.",
    sample:
      "CSV exports skip the last row when the file has exactly 500 entries.",
    start:
      "In the Studio workspace, add a task to Support inbox in Customer support.",
    result:
      "On Approved specs, add steps to reproduce the issue and a test case. Approve the spec, then open Resolved to see the simulated fix. The mock developer never changes code.",
  },
  {
    slug: "research",
    category: "Research",
    title: "Research with an independent archive",
    description:
      "Send one research brief to two review channels. Keep a copy for the archive while a writer turns approved findings into a one-minute script.",
    sample:
      "Compare grid storage technologies. Flag claims that need more evidence.",
    start:
      "In the Studio workspace, run the Researcher directly in the Research factory.",
    result:
      "Open Approved research and Archive. Each has its own review. Approving the research starts the Scriptwriter even if the archive review is still open. Check Scripts for the result. The mock researcher does not search the web.",
  },
];

function diagram(ws: Workspace) {
  const agents = ws.factories.flatMap((factory) =>
    factory.agents.map((agent) => ({ ...agent, factory: factory.name })),
  );
  const steps = [
    ...ws.boards.map((board) => ({
      key: "board-" + board.id,
      name: board.name,
      kind: board.review ? "Review channel" : "Channel",
      incoming: agents
        .filter((agent) => agent.outputs?.includes(board.id))
        .map((agent) => "agent-" + agent.id),
      body: board.review
        ? "A reviewer can edit this task before releasing it or reject it here."
        : "This channel accepts tasks without a review.",
      factory: "",
    })),
    ...agents.map((agent) => ({
      key: "agent-" + agent.id,
      name: agent.name,
      kind: "Agent",
      incoming: (agent.watches ?? []).map((board) => "board-" + board),
      body: agent.instructions,
      factory: agent.factory,
    })),
  ];
  // Rank by actual dependencies. A fork (such as Research → Archive) shares a column.
  const layers: (typeof steps)[] = [];
  const ready = new Set<string>();
  while (ready.size < steps.length) {
    const next = steps.filter(
      (s) => !ready.has(s.key) && s.incoming.every((key) => ready.has(key)),
    );
    if (!next.length)
      throw new Error("Template contains a cycle or invalid channel reference");
    layers.push(next);
    next.forEach((step) => ready.add(step.key));
  }
  const nodes = layers.flatMap((layer, col) =>
    layer.map((step, row) => ({
      ...step,
      x: (col + 0.5) / layers.length,
      y: (row + 0.5) / layer.length,
      inputs: steps
        .filter((node) => step.incoming.includes(node.key))
        .map((node) => node.name),
      outputs: steps
        .filter((node) => node.incoming.includes(step.key))
        .map((node) => node.name),
    })),
  );
  const edges = nodes.flatMap((node) =>
    node.incoming.map((key) => {
      const from = nodes.find((source) => source.key === key)!;
      const middle = (from.x + node.x) / 2;
      return `M${from.x},${from.y} C${middle},${from.y} ${middle},${node.y} ${node.x},${node.y}`;
    }),
  );
  return {
    nodes,
    edges,
    columns: layers.length,
    rows: Math.max(...layers.map((layer) => layer.length)),
  };
}

export const templates = gallery.map((entry) => {
  const yaml = examples[`../../../examples/${entry.slug}/factory.yaml`];
  const { workspaces }: { workspaces: Workspace[] } = parse(yaml);
  if (
    workspaces.some((ws) =>
      ws.factories.some((f) =>
        f.agents.some(
          (agent) =>
            agent.provider !== "mock" ||
            agent.triggers?.some((t) => t.enabled !== false),
        ),
      ),
    )
  ) {
    throw new Error(
      `Review the offline setup for ${entry.slug} before publishing`,
    );
  }
  const workspace = workspaces[0];
  return { ...entry, yaml, workspace, ...diagram(workspace) };
});
