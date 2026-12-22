import { createLucideIcon } from "lucide-react";

/** Revenue leakage in the menus: a pipe with a gap and the drop under it, drawn
 *  in the same lines as every other icon there. */
export const LeakyPipe = createLucideIcon("leaky-pipe", [
  ["path", { d: "M3 3.5v9", key: "left" }],
  ["path", { d: "M21 3.5v9", key: "right" }],
  ["path", { d: "M3 5.5h18", key: "top" }],
  ["path", { d: "M3 10.5h5.5", key: "before" }],
  ["path", { d: "M15.5 10.5H21", key: "after" }],
  [
    "path",
    {
      d: "M12 12.5c1.8 2 2.9 3.6 2.9 5.1a2.9 2.9 0 0 1-5.8 0c0-1.5 1.1-3.1 2.9-5.1Z",
      key: "drop",
    },
  ],
]);

/** The page's one address, and the same page open where what one sale is worth
 *  is set. */
export const LEAKAGE_HREF = "/reports/leakage";
export const LEAKAGE_SALE_HREF = `${LEAKAGE_HREF}?basis=1&change=1`;
