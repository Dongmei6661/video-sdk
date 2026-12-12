import type { ReactNode } from "react";
import type { VideoDocument } from "@prompthon/video-contracts";

export type ReviewTarget = {
  start: number;
  end?: number;
  ids?: string[];
  kind?: "ai" | "note";
  note?: string;
};

export interface ReviewSpan {
  number: number;
  start: number;
  end?: number;
  label: string;
  kind: "ai" | "note" | "change";
}

export interface EditorReview {
  spans: ReviewSpan[];
  add(target: ReviewTarget): void | Promise<boolean | void>;
  resize(number: number, start: number, end: number): void;
  checkpoint?(save: () => Promise<boolean>): void;
  panel(context: {
    document: VideoDocument;
    frame: number;
    seek(frame: number): void;
    select(ids: string[]): void;
  }): ReactNode;
  comparison?: { document: VideoDocument; frame: number };
  returnFrame?(from: VideoDocument, to: VideoDocument, frame: number): number;
  loop?: { start: number; end: number };
}
