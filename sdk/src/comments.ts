import { record } from "./avatars.js";
import type {
  CanvasComment,
  CanvasCommentReply,
  CanvasCommentInput,
  CanvasReplyInput,
  CanvasCommentPosition,
  FactoryInput,
  WorkspaceInput,
} from "./types.js";

function point(value: unknown): value is Record<string, unknown> {
  return record(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
}

export type CommentChange =
  | { operation: "add"; input: CanvasCommentInput }
  | { operation: "reply"; id: string; input: CanvasReplyInput }
  | { operation: "edit"; id: string; text: string; replyId?: string }
  | { operation: "move"; id: string; position: CanvasCommentPosition }
  | { operation: "delete" | "resolve" | "reopen"; id: string };

export function validText(text: unknown): text is string {
  return typeof text === "string" && !!text.trim() && [...text].length <= 4000;
}

export function validReply(value: unknown): value is CanvasCommentReply {
  return (
    record(value) &&
    typeof value.id === "string" &&
    /^[a-z0-9_-]{1,96}$/.test(value.id) &&
    validText(value.text) &&
    typeof value.author === "string" &&
    [...value.author].length <= 128 &&
    typeof value.created === "number" &&
    Number.isSafeInteger(value.created) &&
    value.created >= 0
  );
}

type RawComment = Omit<CanvasComment, "replies"> & { replies?: unknown };

export function validComment(value: unknown): value is RawComment {
  return (
    point(value) &&
    validReply(value) &&
    typeof value.resolved === "boolean" &&
    (value.target === undefined ||
      (typeof value.target === "string" &&
        /^(board|agent|annotation):.+$/.test(value.target)))
  );
}

// Filter unreadable replies on a detached view only. Keep the raw entries in YAML.
export function displayComment({
  replies,
  ...rest
}: RawComment): CanvasComment {
  return Array.isArray(replies)
    ? { ...rest, replies: replies.filter(validReply) }
    : rest;
}

// Match the nodes displayed by the canvas. A workspace board appears in this
// factory only if connected to an agent or explicitly positioned here.
export function commentTargetExists(
  workspace: WorkspaceInput,
  factory: FactoryInput,
  target: string,
): boolean {
  const layout = record(factory.layout) ? factory.layout : {};
  const agents = factory.agents ?? [];
  if (target.startsWith("agent:"))
    return agents.some((a) => target === "agent:" + a.id);
  if (target.startsWith("board:")) {
    const id = target.slice(6);
    return (
      !!workspace.boards?.some((b) => b.id === id) &&
      ((record(layout.positions) && point(layout.positions[target])) ||
        agents.some((a) => a.watches?.includes(id) || a.outputs?.includes(id)))
    );
  }
  return (
    Array.isArray(layout.annotations) &&
    layout.annotations.some((item: unknown) => {
      if (
        !point(item) ||
        typeof item.id !== "string" ||
        target !== "annotation:" + item.id
      )
        return false;
      switch (item.type) {
        case "note":
        case "text":
          return typeof item.text === "string";
        case "image":
          // Image bytes and dimensions are checked when Factory loads the definition.
          return true;
        case "pen":
          return (
            Array.isArray(item.points) &&
            item.points.length > 0 &&
            item.points.length <= 10000 &&
            item.points.every(
              (p) =>
                Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
            )
          );
        default:
          return false;
      }
    })
  );
}
