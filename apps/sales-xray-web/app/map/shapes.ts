/** The map's own shapes, each a file of its own that a browser keeps for good
 *  (they carry a mark of their content in their name). Made by scripts/map. */
import { areasOf, type Areas } from "./topo";

const FILES = {
  world: () => new URL("./data/world.json", import.meta.url),
  states: () => new URL("./data/states.json", import.meta.url),
  outline: () => new URL("./data/outline.json", import.meta.url),
  border: () => new URL("./data/border.json", import.meta.url),
  districts: () => new URL("./data/districts.json", import.meta.url),
  names: () => new URL("./data/names.json", import.meta.url),
};
/** Countries by name, west-east, south-north and rank; states by number. */
export type Names = Readonly<{
  countries: readonly (readonly [string, number, number, number])[];
  states: readonly (readonly [number, number, number])[];
}>;

async function file<T>(name: keyof typeof FILES): Promise<T> {
  const answer = await fetch(FILES[name]());
  if (!answer.ok) throw new Error(`${name} ${answer.status}`);
  return (await answer.json()) as T;
}
export const shape = async (
  name: Exclude<keyof typeof FILES, "names">,
): Promise<Areas> => areasOf(await file(name));
export const names = () => file<Names>("names");
