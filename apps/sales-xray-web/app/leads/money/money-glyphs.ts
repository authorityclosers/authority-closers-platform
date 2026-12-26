/**
 * The big amount as outlines: the figures Home's number is cut from
 * (dashboard/hero-late-glyphs.ts) and, from the same typeface (Plus Jakarta
 * Sans, extra bold; SIL Open Font License), the rupee sign, the point and the
 * letters of lakh and crore.
 */
import { GLYPHS } from "../../dashboard/hero-late-glyphs";
import type { NumberGlyph } from "../../dashboard/hero-late-number";

const MORE: typeof GLYPHS = {
  "₹": {
    w: 687,
    d: "M400 0 66 270V405H353Q386 405 410 418Q434 431 448 454Q461 477 461 507Q461 538 448 561Q434 584 410 597Q386 610 353 610H66V745H676V655H503L542 685Q577 654 596 610Q616 566 616 507Q616 431 582 378Q547 325 488 298Q428 270 352 270H227L242 313L626 0ZM66 463V553H676V463Z",
  },
  ".": { w: 270, d: "M60 0V150H210V0Z" },
  L: { w: 547, d: "M66 0V745H221V135H536V0Z" },
  C: {
    w: 772,
    d: "M420 -12Q340 -12 272 17Q203 46 152 98Q101 150 72 220Q44 290 44 373Q44 456 72 526Q100 597 151 648Q202 700 270 728Q339 757 420 757Q501 757 566 730Q630 703 675 658Q720 613 739 558L602 492Q583 546 536 582Q488 617 420 617Q354 617 304 586Q254 555 226 500Q199 446 199 373Q199 300 226 245Q254 190 304 159Q354 128 420 128Q488 128 536 164Q583 199 602 253L739 187Q720 132 675 87Q630 42 566 15Q501 -12 420 -12Z",
  },
  r: {
    w: 386,
    d: "M55 0V546H195V415L185 434Q203 503 244 528Q286 552 343 552H375V422H328Q273 422 239 388Q205 355 205 294V0Z",
  },
};
const GAP = 6;

/** "₹4.8L" as outlines side by side. */
export function moneyGlyphs(text: string): {
  glyphs: NumberGlyph[];
  width: number;
} {
  let x = 0;
  const glyphs: NumberGlyph[] = [];
  for (const figure of text) {
    const glyph = MORE[figure] ?? GLYPHS[figure];
    if (!glyph) continue;
    glyphs.push({ d: glyph.d, x });
    x += glyph.w + GAP;
  }
  return { glyphs, width: Math.max(1, x - GAP) };
}
