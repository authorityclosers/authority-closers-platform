"use client";

// React context lives apart from after-first-paint.ts so server pages that
// reach the scheduler through telemetry never import createContext.
import { createContext, useContext } from "react";

/**
 * Inside the app's frame (sidebar, bars, menus) its shared readers (your
 * photo's character, your profile, the logo) wait for the first paint; the
 * page's own content reads at once. False outside the frame.
 */
export const FrameReads = createContext(false);
export const useFrameReads = () => useContext(FrameReads);
