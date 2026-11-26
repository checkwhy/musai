export const ACTIONS = ["rule", "set-aside", "override-person", "configure-floor", "install"] as const;

export type Action = (typeof ACTIONS)[number];

export function isAction(value: unknown): value is Action {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}
