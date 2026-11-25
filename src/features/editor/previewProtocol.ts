import type { PreviewFormat } from "./previewFormat";

export type PreviewRequest = {
  version: number;
  baseVersion: number | null;
  text: string;
  format: PreviewFormat;
};
export type PreviewPatch = {
  // null is a complete block snapshot. Numbers reuse an already displayed block.
  baseVersion: number | null;
  blocks: (number | string)[];
};
export type PreviewReply = {
  version: number;
  html?: string;
  patch?: PreviewPatch;
  error?: string;
};
