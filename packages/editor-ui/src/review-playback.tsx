import React, { useEffect, useRef, useState } from "react";
import {
  duration,
  referencedAssets,
  type AssetRef,
  type VideoDocument,
} from "@prompthon/video-contracts";
import { VideoPlayer, type PlayerRef } from "@prompthon/video-renderer/player";
import { resolveAssetUrls } from "./asset-urls.js";

export function ReviewPlayback({
  document,
  frame,
  resolve,
}: {
  document: VideoDocument;
  frame: number;
  resolve(asset: AssetRef): Promise<string>;
}) {
  const [urls, setUrls] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState("");
  const player = useRef<PlayerRef>(null);
  useEffect(() => {
    let active = true;
    setUrls(null);
    setError("");
    void resolveAssetUrls(
      referencedAssets(document.graph),
      resolve,
      () => active,
    )
      .then((value) => {
        if (active) setUrls(value);
      })
      .catch((problem) => {
        if (active) setError(String(problem.message));
      });
    return () => {
      active = false;
    };
  }, [document, resolve]);
  useEffect(() => {
    if (urls)
      player.current?.seekTo(
        Math.max(0, Math.min(frame, duration(document.graph) - 1)),
      );
  }, [urls, frame, document]);
  if (error) return <p role="alert">{error}</p>;
  if (!urls) return <p role="status">Loading preview…</p>;
  return (
    <VideoPlayer
      ref={player}
      document={document}
      controls
      resolveAsset={(asset) => urls[asset.id + "@" + asset.version] ?? ""}
    />
  );
}
