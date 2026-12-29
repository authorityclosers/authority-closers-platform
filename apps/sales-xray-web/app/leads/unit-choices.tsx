"use client";

import styles from "./price-ask.module.css";
import { unitChoices } from "./price-talk";

/** "2.5" typed alone: thousand, lakh or crore, one tap each. A phone's number
 *  keys have no letters, so it is asked, never guessed. */
export function UnitChoices({
  bare,
  onPick,
}: {
  bare: string;
  /** The amount as it would be typed: "2.5 lakh". */
  onPick: (text: string) => void;
}) {
  return unitChoices(bare).map((unit) => (
    <button
      key={unit.label}
      type="button"
      className={styles.unit}
      aria-label={unit.text}
      onClick={() => onPick(unit.text)}
    >
      {unit.label}
    </button>
  ));
}

/** Under a deal's amount: the choices while its number stands alone. */
export function DealUnits(props: {
  bare: string;
  onPick: (text: string) => void;
}) {
  return (
    <div className={styles.back} role="group" aria-label="How much is it?">
      <UnitChoices {...props} />
    </div>
  );
}
