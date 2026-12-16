# Working on Factory

Read [VISION.md](VISION.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [SPEC.md](SPEC.md). Treat the README as the current feature inventory.

## Feature parity is required

Every product capability must be usable through **all six interfaces** — the UI, CLI, MCP, HTTP API, Zelto Factory SDK and Factory Chat. If a user can do it in the UI, a developer or agent must be able to achieve the same result through each other interface. Apply this rule to new features and changes to existing behavior.

- Implement the operation once in Rust. Use the same workspace scope, permissions, validation, approval rules and outcomes across interfaces. Provide clear CLI help, machine-readable output, discoverable MCP tools and typed SDK methods.
- Teach Factory Chat what exists and how to act on it. Update its workspace context, instructions, supported operations and validation together. For edits, show the actual proposed result in the preview and apply it through the shared service under the selected permission mode. Describing a feature or suggesting a workaround does not count as supporting it.
- Before shipping, verify the same user scenario through all six interfaces. Add regression coverage for the resulting state, including a natural-language Factory Chat request with a mock provider and the preview and apply flow for edits. Report what was tested on each interface. Any missing path means the feature is incomplete.

Keep business rules in Rust. Scope every lookup and idempotency key to its workspace. Preserve unknown layout data. Never let a portable definition supply shell commands or credentials. Use isolated fixtures and mock workers for tests. Exercise duplicate deliveries, stale decisions and restart recovery when changing task transitions.

Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`. Keep the sample definition valid. Document behavior and migration requirements whenever changing its schema.

## UI pickers

Use the shared `Select` from [ui/src/Select.tsx](ui/src/Select.tsx) for single-choice dropdowns. Do not introduce native `<select>` menus. Reuse the specialized model or permission picker when those controls fit. Keep the visible label and accessible name consistent. Test opening, keyboard selection, Escape and the selected value in the relevant dialog or sidebar using the combobox and option roles.
