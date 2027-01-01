"use client";

/** The map on Results: one row to it. Its numbers are on the map itself. */
import { ChevronRight, MapPinned } from "lucide-react";
import Link from "next/link";

import { MAP_HREF } from "../map/map-href";
import styles from "./reports.module.css";

export function MapRow() {
  return (
    <div className={styles.rows}>
      <Link
        data-sx-feature="reports_hub_link_open"
        className={styles.row}
        href={MAP_HREF}
        prefetch={false}
        data-tone="green"
      >
        <span className={styles.icon} aria-hidden="true">
          <MapPinned size={20} />
        </span>
        <strong>Map</strong>
        <span className={styles.figures}>Leads and customers by city</span>
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </div>
  );
}
