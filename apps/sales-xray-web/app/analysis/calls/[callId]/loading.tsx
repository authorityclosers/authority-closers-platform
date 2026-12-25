"use client";

import { usePathname } from "next/navigation";

import { storyIdFromPath } from "../../../analysis-routes";
import { StoryOpening } from "../../../call-story/story-opening";
import { CallOpeningSkeleton } from "../../../shell/call-opening-skeleton";

/** A saved call opens with its own outline, never New analysis's. */
export default function CallLoading() {
  return storyIdFromPath(usePathname() ?? "") ? (
    <StoryOpening />
  ) : (
    <CallOpeningSkeleton />
  );
}
