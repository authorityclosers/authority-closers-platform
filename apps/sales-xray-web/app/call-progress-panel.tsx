"use client";

import type { ComponentProps } from "react";

import { AcquisitionProcessingPanel } from "./acquisition-processing-panel";
import { useUploadArrived } from "./hooks/upload-session";

type Props = Omit<
  ComponentProps<typeof AcquisitionProcessingPanel>,
  "upload"
> & {
  /** The file is still on its way; the call doesn't exist yet. */
  sending?: boolean;
};

/**
 * The analysis panel, told how much of the file has gone while it is sent.
 * A percent draws the panel again, never the studio around it; and sending
 * and analysing are one panel in one place, so its picture stays on screen.
 */
export function CallProgressPanel({ sending = false, ...panel }: Props) {
  const arrived = useUploadArrived();
  return (
    <AcquisitionProcessingPanel
      {...panel}
      upload={sending ? { fraction: arrived } : undefined}
    />
  );
}
