export const integrations = [
  {
    id: "t3-code",
    name: "T3 Code",
    icon: "t3",
    description:
      "Send a Factory task to a specific T3 project and bring the result back to a channel.",
    requires:
      "Factory owner access, Node.js 24 on the Factory host, and a trusted T3 Code project.",
    steps: [
      {
        title: "Copy the MCP URL",
        text: "In T3 Code, open Settings → Sharing & access → Use in another app (MCP). Copy the URL. For two different computers, use the T3 Connect HTTPS address.",
      },
      {
        title: "Connect the workspace",
        text: "On the Factory host, open Settings → T3 Code → Add connection. Name this server, paste the URL and approve the sign-in in T3. Read-only access lets you browse choices. Running tasks requires at least supervised access.",
      },
      {
        title: "Choose where the agent works",
        text: "Select the agent on the canvas. Choose T3 Code and select the connection, environment, repository, provider and model. Start with supervised approval. Save the agent and check its settings in Doctor.",
      },
      {
        title: "Test one task",
        text: "Run the agent with “Read the README and summarize the setup steps. Leave all files unchanged.” Check the thread in T3 and open the result in Factory. If you connected an output channel, the reply also appears there.",
      },
    ],
    note: "By default, Factory asks T3 to settle a successful thread after saving its result. A thread that needs approval stays open. Check T3 before retrying a task to avoid starting a second thread.",
    learn: "/docs/t3",
    learnLabel: "T3 permissions and thread handling",
  },
  {
    id: "codex",
    name: "Codex",
    icon: "codex",
    description:
      "Use your ChatGPT sign-in to design a workflow in Factory Chat, or give Codex read-only access over MCP.",
    requires:
      "A Factory project, owner access and a ChatGPT account with Codex access.",
    steps: [
      {
        title: "Sign in on the Factory host",
        text: "In the Chat model picker, choose Codex. If the CLI is missing, choose Install Codex CLI. Run these commands as the user who starts Factory and choose Sign in with ChatGPT. Factory Chat requires a ChatGPT login.",
        command: "codex login\ncodex login status",
      },
      {
        title: "Preview a change in Factory Chat",
        text: "Choose Refresh models, select Codex and use Ask first. Try “Create a channel named Release notes and a writer that drafts notes for review.” Check the proposed connections before approving. Setting up Chat leaves each canvas agent’s provider unchanged.",
      },
      {
        title: "Inspect the project from Codex",
        text: "To work from Codex itself, run the following in the directory containing factory.yaml. This installs the Factory skill and registers the read-only MCP server for your local user. Open a new Codex conversation and ask “Which channels have a review step?”",
        command: "factory connect codex",
      },
    ],
    note: "Factory Chat sends your prompt and workspace context to OpenAI. A connected MCP client can read task history across the project. Only register a project you trust that client to inspect.",
    learn: "/docs/local-agents",
    learnLabel: "Run a canvas agent with a model",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    icon: "claude",
    description:
      "Plan workflows in Factory Chat on your own machine or inspect a Factory project from Claude Code.",
    requires:
      "A private machine, a Factory project you own and a Claude Code login. Keep Factory on loopback.",
    steps: [
      {
        title: "Sign in to Claude Code",
        text: "Choose Claude Code in the Factory Chat model picker. If needed, choose Install Claude Code CLI. Sign in from a terminal on the same computer using the account that runs Factory.",
        command: "claude auth login",
      },
      {
        title: "Enable Claude for this server session",
        text: "Stop any existing Factory server for this project. In the directory containing factory.yaml, start Factory with the opt-in below. Open a new Factory Chat, select Claude Code and choose a model.",
        command: "FACTORY_CLAUDE=1 factory serve",
      },
      {
        title: "Review a proposal",
        text: "Choose Ask first and ask “Create an editorial workflow that waits for a person to approve each brief before drafting a script.” Check where the review happens. Approve the plan or ask for a revision.",
      },
      {
        title: "Connect from Claude Code",
        text: "If you prefer to work in Claude Code, run this in your project directory to install the skill and read-only MCP connection. Start a fresh conversation and ask Claude to explain the handoff.",
        command: "factory connect claude",
      },
    ],
    note: "Factory Chat shares your prompt, recent conversation and workspace context with Claude Code. This opt-in applies to Chat only. Restart without FACTORY_CLAUDE to disable it. Keep the server private and never forward its port.",
    learn: "/docs/chat-providers",
    learnLabel: "Chat provider settings and access",
  },
];

export const guides = [
  {
    id: "support-handoff",
    title: "Turn a support ticket into a reviewed engineering spec",
    description:
      "Run two mock agents from the terminal. Catch a duplicate submission and check that the developer receives your edit.",
    label: "CLI",
    template: "support",
    steps: [
      {
        title: "Create an isolated support project",
        text: "With the Factory CLI installed, initialize the default starter in a fresh directory. It includes a support team and an engineering team in the Studio workspace.",
        command:
          "mkdir support-demo && cd support-demo\nfactory init\nfactory validate",
      },
      {
        title: "Deliver the same ticket twice",
        text: "Run the same submission twice, as if an upstream service retried a request. Check the returned task IDs. Both commands should report the same ID because the workspace, target and key match.",
        command:
          'factory enqueue -w studio inbox "CSV exports skip the last row" --key ticket-42\nfactory enqueue -w studio inbox "CSV exports skip the last row" --key ticket-42',
      },
      {
        title: "Read the draft before releasing it",
        text: "Process the inbox and find the Review row on #specs. Replace TASK_ID with the ID from that row. The draft has its own ID, separate from the incoming ticket.",
        command:
          "factory work -w studio\nfactory tasks -w studio\nfactory tasks -w studio TASK_ID",
      },
      {
        title: "Approve an edited spec",
        text: "Use the task ID and numeric version you just inspected in place of TASK_ID and VERSION. If someone else changed the draft, read it again before approving.",
        command:
          'factory approve -w studio TASK_ID --version VERSION "Include the last CSV row and cover a one-row export in a regression test."\nfactory work -w studio\nfactory tasks -w studio',
      },
    ],
    outcome:
      "Open the result on #resolved with factory tasks -w studio followed by its ID. Look for “one-row export” in the simulated fix. Only the approved text reached the developer. No repository files were changed.",
  },
  {
    id: "content-review",
    title: "Review a brief before an agent writes the script",
    description:
      "Pass one idea through two editorial reviews on the canvas. Try it offline with the content starter.",
    label: "Canvas",
    template: "content",
    steps: [
      {
        title: "Start a content project",
        text: "With the Factory CLI installed, run these commands in a new folder. Open the printed local URL, create your owner account and select Factories → Research.",
        command:
          "mkdir editorial-demo && cd editorial-demo\nfactory init --template content\nfactory serve",
      },
      {
        title: "Send the researcher one source note",
        text: "Click + on Topics and enter “A launch checklist reduced our meeting from 60 minutes to 15.” Choose Add task. The researcher uses a mock template so you can inspect the handoff without a model account.",
      },
      {
        title: "Edit the working brief",
        text: "In Channels → Available, pick up Approved briefs. Open Assigned to me and replace the review draft with “Open with the 45 minutes saved. Explain how the team used a launch checklist.” Choose Approve and release.",
      },
      {
        title: "Check the script against your change",
        text: "Pick up Ready to record from Available. Open Assigned to me and find “45 minutes saved” inside the mock script. Replace it with your finished script and choose Approve and release.",
      },
    ],
    outcome:
      "The Script factory used the edited brief from Research. Open Ready to record on its canvas and follow the parent task back to your source. The script stays in Factory until you decide what to do with it.",
  },
];
