import { notFound } from "next/navigation";

import { ProductUse } from "./preview";

/** Local visual review of products and payment links on a lead and in a chat. Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <ProductUse />;
}
