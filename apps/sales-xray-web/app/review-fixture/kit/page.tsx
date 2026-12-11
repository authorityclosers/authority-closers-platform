import { notFound } from "next/navigation";

import { KitGalleryBranch } from "./calm-kit-gallery";

/** Local review of the page kit (app/ui/kit). Never in a production build. */
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <KitGalleryBranch />;
}
