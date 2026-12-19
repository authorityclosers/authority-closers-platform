import { notFound } from "next/navigation";

import { PaymentsPreview } from "./payments-preview";

/** Local visual review of Settings › Payments and a lead's money. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <PaymentsPreview />;
}
