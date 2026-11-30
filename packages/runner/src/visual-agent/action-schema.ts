import { VisualActionSchema, type VisualAction } from "../../../protocol/src/visual-agent.ts";

export class VisualActionInvalidError extends Error {
  readonly code = "VISUAL_ACTION_INVALID";

  constructor() {
    super("VISUAL_ACTION_INVALID");
    this.name = "VISUAL_ACTION_INVALID";
  }
}

export function validateVisualAction(input: unknown): VisualAction {
  const result = VisualActionSchema.safeParse(input);
  if (!result.success) throw new VisualActionInvalidError();
  return result.data;
}
