import { Factory } from "@zelto/factory";

// The example creates a fresh workspace with two mock workers. Nothing runs
// against existing boards, external providers or real support tickets.
export async function support(client: Factory) {
  const id = "sdk-" + crypto.randomUUID().slice(0, 8);
  await client.createWorkspace({
    id,
    name: "SDK support demo",
    logo: "gate",
    boards: [
      { id: "inbox", name: "Support inbox" },
      { id: "specs", name: "Approved specs" },
    ],
    factories: [
      {
        id: "support",
        name: "Support",
        agents: [
          {
            id: "writer",
            name: "Spec writer",
            provider: "mock",
            watches: ["inbox"],
            outputs: ["specs"],
            instructions: "Reproduce and test {{input}}",
            approval: true,
          },
        ],
      },
      {
        id: "engineering",
        name: "Engineering",
        agents: [
          {
            id: "developer",
            name: "Developer",
            provider: "mock",
            watches: ["specs"],
            instructions: "Simulated fix for {{input}}",
          },
        ],
      },
    ],
  });
  console.log("Created workspace", id);
  const workspace = client.workspace(id);
  const issue = await workspace.enqueue("inbox", "a blank CSV export", {
    key: "ticket-42",
  });
  console.log("Support inbox  →", issue.input);

  const draft = await client.waitFor(issue);
  if (draft.status !== "review") throw Error(draft.error || draft.status);
  console.log("Spec review    →", draft.output);
  // Only the demo's synthetic task is approved. In a real app, show the
  // draft to the reviewer and pass back that exact revision after approval.
  await client.approve(draft, draft.output + " on Safari");
  const handoff = (await workspace.tasks("specs")).find(
    (task) => task.parent === issue.id,
  );
  if (!handoff) throw Error("Missing engineering handoff");
  console.log("Approved specs →", handoff.input);

  const result = await client.waitFor(handoff);
  if (result.status !== "completed") throw Error(result.error || result.status);
  console.log("Engineering    →", result.output);
  return result;
}

if (import.meta.main) await support(new Factory({ baseUrl: process.argv[2] }));
