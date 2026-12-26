/** Meta's and Google Ads' own logos on one tile, for Campaigns and its tracking page. */
import type { CSSProperties } from "react";

import { MetaLogo } from "../leads/source-mark";
import { BrandTile } from "../ui/brand-tile";
import type { Platform } from "./campaigns-client";
import styles from "./ad-mark.module.css";

export function AdMark({
  platform,
  size,
}: {
  platform: Platform;
  size: number;
}) {
  if (platform === "google")
    return <BrandTile brands={["googleads"]} size={size} />;
  return (
    <span
      className={styles.tile}
      style={{ "--tile": `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <MetaLogo className={styles.meta} />
    </span>
  );
}
