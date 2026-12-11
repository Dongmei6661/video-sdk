import React from "react";
import { Composition, registerRoot } from "remotion";
import { VideoComposition } from "@prompthon/video-renderer";
import {
  createDocument,
  duration,
  projectData,
  type VideoDocument,
} from "@prompthon/video-contracts";

type Props = { document: VideoDocument; media: Record<string, string> };

function RenderVideo({ document, media }: Props) {
  return (
    <VideoComposition
      document={document}
      resolveAsset={(asset) => media[asset.id + "@" + asset.version] ?? ""}
    />
  );
}

registerRoot(() => (
  <Composition
    id="Promeo"
    component={RenderVideo}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={90}
    defaultProps={{ document: createDocument(), media: {} } satisfies Props}
    calculateMetadata={({ props }) => {
      const { width, height, fps } = projectData(props.document.graph);
      return {
        width,
        height,
        fps,
        durationInFrames: duration(props.document.graph),
      };
    }}
  />
));
