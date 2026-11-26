import { ANCHOR_LABEL_WIDTH, type RecordId } from "@musai/records";

/** Re-exported so the fold and a surface's grammar never disagree on a label's width. */
export { ANCHOR_LABEL_WIDTH };

/** One footnote label, resolved through the document's own receipts section, never the store. */
export interface AnchorResolution {
  readonly label: string;
  readonly selector: string | null;
  readonly fullId: RecordId | null;
  /** Whether its binding line names the digest of its sentence as it stands. */
  readonly checked: boolean;
}

export interface AnchorParseResult {
  readonly anchors: readonly AnchorResolution[];
}
