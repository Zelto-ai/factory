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
      { id: "specs", name: "Specs", review: true },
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

  const written = await client.waitFor(issue);
  if (written.status !== "completed") throw Error(written.error || written.status);
  const draft = (await workspace.tasks("specs")).find(
    (task) => task.parent === written.id,
  );
  if (!draft || draft.status !== "review") throw Error("Missing channel review");
  console.log("Spec review    →", draft.output);
  // Only this demo's synthetic task is approved automatically. In a real app,
  // pass the exact channel revision a person inspected back after approval.
  const handoff = await client.approve(draft, draft.output + " on Safari");
  console.log("Approved specs →", handoff.input);

  const result = await client.waitFor(handoff);
  if (result.status !== "completed") throw Error(result.error || result.status);
  console.log("Engineering    →", result.output);
  return result;
}

if (import.meta.main) {
  const url = new URL(process.argv[2] ?? "http://127.0.0.1:4141");
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Use a trusted local Factory URL, e.g. http://127.0.0.1:4141.");

  const client = new Factory({ baseUrl: url.origin });
  const session = await client.session();
  if (!session.initialized)
    throw Error("Create the owner account in Factory first.");
  let owner = session.local;
  if (!session.local) {
    const email = process.env.FACTORY_EMAIL;
    const password = process.env.FACTORY_PASSWORD;
    if (!email || !password)
      throw Error(
        "Set FACTORY_EMAIL and FACTORY_PASSWORD for the instance owner.",
      );
    const account = await client.login({ email, password }).catch(() => {
      throw Error("Sign-in failed. Check your Factory account and port.");
    });
    owner = account.user?.owner === true;
  }
  try {
    if (!owner)
      throw Error(
        "Creating the example workspace requires the instance owner.",
      );
    await support(client);
  } finally {
    if (!session.local) await client.logout();
  }
}
