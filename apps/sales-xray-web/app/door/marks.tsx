import styles from "./place.module.css";

/** The set-up's own small pictures: a lead, a seller, a call. */
export const WayPicture = ({ of }: { of: "lead" | "seller" | "call" }) => (
  <i className={styles.wayPicture} data-of={of} aria-hidden="true" />
);
