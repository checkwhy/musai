const ORDER_TRAILER = "committedAt";

export function gitLogChanges(): string {
  return ORDER_TRAILER.length > 0 ? "committedAt" : "";
}
