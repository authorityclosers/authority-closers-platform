/**
 * One limit for every 3D drawing on a page. A phone's browser holds only a few
 * and takes the oldest away without asking; each one also costs memory. A new
 * drawing over the limit closes the oldest that may go, and its still picture
 * stands in.
 */
export const MOST_DRAWINGS = 2;

type Open = { close: () => void; stays: boolean };
const open: Open[] = [];

/** Says that a drawing stands. `close` puts its still picture back and frees
 *  the drawing; `stays`: the page's first picture, closed for no other. Answers
 *  what to call once it is closed. */
export function openDrawing(close: () => void, stays = false): () => void {
  const mine: Open = { close, stays };
  open.push(mine);
  const gone = () => {
    const at = open.indexOf(mine);
    if (at >= 0) open.splice(at, 1);
  };
  while (open.length > MOST_DRAWINGS) {
    const at = open.findIndex((one) => one !== mine && !one.stays);
    if (at < 0) break;
    open.splice(at, 1)[0].close();
  }
  return gone;
}
