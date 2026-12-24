"use client";

import { createAvatar } from "@dicebear/core";
import { micah } from "@dicebear/collection";
import { useMemo } from "react";

const CHARACTER_BG = [
  "d7f5e9",
  "e7e2ff",
  "ffe8cc",
  "dff1ff",
  "ffe0e6",
  "eef7d6",
];

/** owner 15 Nov: anyone without a photo gets an illustrated character (DiceBear
 *  "Micah" by Micah Lanier, CC BY 4.0), the same one every time for that person.
 *  Its drawing kit loads apart from Home: most of a floor has photos. */
export function DrawnFace({ id, name }: { id: string; name: string }) {
  const src = useMemo(
    () =>
      createAvatar(micah, {
        seed: id,
        backgroundColor: CHARACTER_BG,
        radius: 50,
        mouth: ["smile", "laughing", "smirk"],
      }).toDataUri(),
    [id],
  );
  // eslint-disable-next-line @next/next/no-img-element -- an inline SVG drawn here, not a file
  return <img src={src} alt="" aria-label={name} data-character="" />;
}
