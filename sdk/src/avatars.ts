import type { FactoryInput } from "./types.js";

export const agentIcons = Object.freeze([
  "gable",
  "shift",
  "ridge",
  "pip",
  "forge",
  "bud",
  "scout",
  "tuck",
] as const);

export const agentColors = Object.freeze({
  Mint: "#86f8cf",
  Sky: "#8ccaff",
  Lilac: "#c0acff",
  Rose: "#ffa6d8",
  Coral: "#ff9c88",
  Gold: "#ffd378",
  Lime: "#c4ee85",
} as const);

export interface AgentAvatar {
  icon: (typeof agentIcons)[number];
  /** A preset or custom six-digit hex color with a leading #. */
  color: string;
}

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** Resolve the appearance as the editor does, without modifying layout. */
export function agentAvatar(
  factory: FactoryInput,
  agentId: string,
): AgentAvatar {
  const map = record(factory.layout) && factory.layout.agentAvatars;
  const entry = record(map) && Object.hasOwn(map, agentId) && map[agentId];
  const { icon, color } = record(entry) ? entry : {};
  return {
    icon: agentIcons.find((face) => face === icon) ?? "gable",
    color: validColor(color) ? color.toLowerCase() : agentColors.Mint,
  };
}

const palette = agentIcons.flatMap((icon) =>
  Object.values(agentColors).map((color) => ({ icon, color })),
);

/** Predict the default for an agent before adding it to the factory. */
export function suggestAgentAvatar(
  workspaceId: string,
  factory: FactoryInput,
  agentId: string,
): AgentAvatar {
  const used = new Set(
    (factory.agents ?? []).map(({ id }) => {
      const { icon, color } = agentAvatar(factory, id);
      return icon + color;
    }),
  );
  const unused = palette.filter(({ icon, color }) => !used.has(icon + color));
  const choices = unused.length ? unused : palette;
  // Keep this FNV-1a seed and preset order in sync with chat_plan.rs.
  let hash = 0x811c9dc5;
  const key = [workspaceId, factory.id, agentId].join("\0");
  for (const byte of new TextEncoder().encode(key))
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return { ...choices[hash % choices.length]! };
}
