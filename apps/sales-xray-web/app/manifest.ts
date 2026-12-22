import type { MetadataRoute } from "next";

import { RECORDING_TYPES } from "./report-library/upload-handoff";
import { WINDOW_COLOUR } from "./window-colour";

// Installable Sales X-Ray: name, colours and the brand B icons (owner's pick, 23 Oct 2026).
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Sales XRay",
    short_name: "Sales XRay",
    description: "Calls, leads and AI coaching for Indian sales teams.",
    id: "/",
    start_url: "/",
    display: "standalone",
    // A second click on the icon brings the open window forward, on the page it
    // was; shell/computer-window.ts takes what was opened with it.
    launch_handler: { client_mode: ["focus-existing", "auto"] },
    file_handlers: [{ action: "/analysis/new", accept: RECORDING_TYPES }],
    shortcuts: [
      { name: "Leads", url: "/leads" },
      { name: "Tasks", url: "/leads?tab=tasks" },
      { name: "Calls", url: "/analysis/calls" },
      { name: "Add a call", url: "/analysis/new" },
    ],
    background_color: "#0B4A44",
    // The title bar of the installed window, until the page sets its own.
    theme_color: WINDOW_COLOUR.light,
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
