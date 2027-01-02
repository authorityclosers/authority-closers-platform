"use client";

import { late } from "../ui/late";
import { CallRowsSkeleton } from "./call-rows-skeleton";

const CompanyCalls = late<{ week: boolean }>(
  () => import("./company-calls").then((m) => m.CompanyCalls),
  () => <CallRowsSkeleton label="Loading calls" />,
);

/** Keep the phone's lead actions out of the web report and upload entry bundles. */
export function CompanyWeek() {
  return <CompanyCalls week />;
}
