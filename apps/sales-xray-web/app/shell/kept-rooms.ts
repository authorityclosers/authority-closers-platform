/**
 * How tall a part of the page stood last on this device, so it waits as tall as
 * that from the first paint. Recents sits at a computer's side panel's foot:
 * with three waiting rows it grew up over the panel on every opening (23 Dec
 * 2026); on Growth's quiet morning the page below moved when nobody had called
 * lately. The root layout puts the sizes on <html> before anything is drawn.
 * Sizes only: never a call or a name.
 */
const KEY = "sx:rooms";
const PROPERTY = "--sx-room-";

export type Room = "recents" | "growthquiet" | "growthfirst";

/** For the root layout, before the page paints. */
export function roomsInitScript(): string {
  const names = JSON.stringify({ key: KEY, property: PROPERTY });
  return `(function(){try{var n=${names},r=JSON.parse(localStorage.getItem(n.key)||"{}");for(var k in r)if(/^[a-z]{1,16}$/.test(k)&&r[k]>0&&r[k]<600)document.documentElement.style.setProperty(n.property+k,Math.round(r[k])+"px")}catch(e){}})();`;
}

/** The part is here with all it has: the next opening waits as tall. */
export function keepRoom(room: Room, height: number) {
  if (!(height > 0 && height < 600)) return;
  document.documentElement.style.setProperty(
    `${PROPERTY}${room}`,
    `${height}px`,
  );
  try {
    const kept = JSON.parse(window.localStorage.getItem(KEY) || "{}") as Record<
      string,
      number
    >;
    if (kept[room] === height) return;
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ ...kept, [room]: height }),
    );
  } catch {
    // Not kept this time: the next opening waits at its usual height.
  }
}
