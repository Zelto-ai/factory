# Working on Factory

Read [VISION.md](VISION.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [SPEC.md](SPEC.md). Treat the README as the current feature inventory.

Every capability must be usable by an agent through CLI/MCP, a human through the UI, a developer through a CLI with excellent DX, and a developer or coding agent through the Zelto Factory SDK. Report missing paths when shipping an incremental layer.

Keep business rules in Rust. Scope every lookup and idempotency key to its workspace. Preserve unknown layout data. Never let a portable definition supply shell commands or credentials. Use isolated fixtures and mock workers for tests. Exercise duplicate deliveries, stale decisions and restart recovery when changing task transitions.

Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`. Keep the sample definition valid. Document behavior and migration requirements whenever changing its schema.

## UI pickers

Use the shared `Select` from [ui/src/Select.tsx](ui/src/Select.tsx) for single-choice dropdowns. Do not introduce native `<select>` menus. Reuse the specialized model or permission picker when those controls fit. Keep the visible label and accessible name consistent. Test opening, keyboard selection, Escape and the selected value in the relevant dialog or sidebar using the combobox and option roles.
