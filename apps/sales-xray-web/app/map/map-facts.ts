/**
 * What is known of each state for everybody: how many people live there and how
 * many of them in towns. Census of India 2011, in today's states; it is the last
 * one published, and the screen says so. Ladakh's town figure is not given apart.
 * The key is the state's number in the government's directory, as on the shapes.
 */
export type StateFacts = Readonly<{
  name: string;
  people: number;
  towns: number | null;
}>;

const row = (
  name: string,
  people: number,
  towns: number | null,
): StateFacts => ({ name, people, towns });

export const CENSUS = "Census 2011";
export const STATES: Readonly<Record<number, StateFacts>> = {
  1: row("Jammu and Kashmir", 12267032, 3202812),
  2: row("Himachal Pradesh", 6864602, 688552),
  3: row("Punjab", 27743338, 10399146),
  4: row("Chandigarh", 1055450, 1026459),
  5: row("Uttarakhand", 10086292, 3049338),
  6: row("Haryana", 25351462, 8842103),
  7: row("Delhi", 16787941, 16368899),
  8: row("Rajasthan", 68548437, 17048085),
  9: row("Uttar Pradesh", 199812341, 44495063),
  10: row("Bihar", 104099452, 11758016),
  11: row("Sikkim", 610577, 153578),
  12: row("Arunachal Pradesh", 1383727, 317369),
  13: row("Nagaland", 1978502, 570966),
  14: row("Manipur", 2570390, 776515),
  15: row("Mizoram", 1097206, 571771),
  16: row("Tripura", 3673917, 961453),
  17: row("Meghalaya", 2966889, 595450),
  18: row("Assam", 31205576, 4398542),
  19: row("West Bengal", 91276115, 29093002),
  20: row("Jharkhand", 32988134, 7933061),
  21: row("Odisha", 41974219, 7003656),
  22: row("Chhattisgarh", 25545198, 5937237),
  23: row("Madhya Pradesh", 72626809, 20069405),
  24: row("Gujarat", 60439692, 25745083),
  27: row("Maharashtra", 112374333, 50818259),
  28: row("Andhra Pradesh", 49577103, 14610410),
  29: row("Karnataka", 61095297, 23625962),
  30: row("Goa", 1458545, 906814),
  31: row("Lakshadweep", 64473, 50332),
  32: row("Kerala", 33406061, 15934926),
  33: row("Tamil Nadu", 72147030, 34917440),
  34: row("Puducherry", 1247953, 852753),
  35: row("Andaman and Nicobar", 380581, 143488),
  36: row("Telangana", 35003674, 13608665),
  37: row("Ladakh", 274000, null),
  38: row("Dadra, Nagar Haveli, Daman and Diu", 585764, 342254),
};
