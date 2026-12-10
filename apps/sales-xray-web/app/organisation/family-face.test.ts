import { describe, expect, it } from "vitest";

import { memberFace } from "./family";

const PERSON = "0000000a-0000-4000-8000-000000000001";
const CHARACTERS = [
  { key: "fox", label: "Fox", url: "/v1/people/characters/fox?v=11111111" },
  { key: "owl", label: "Owl", url: "/v1/people/characters/owl?v=22222222" },
];

describe("memberFace", () => {
  it("shows a member's own photo first", () => {
    const photo = `/v1/people/${PERSON}/photo?v=abcdef12`;
    expect(memberFace(PERSON, { [PERSON]: photo }, CHARACTERS)).toBe(photo);
  });

  it("shows their character without a photo, the same one the server picks", () => {
    // 0x0000000a = 10; 10 % 2 = 0: the first character.
    expect(memberFace(PERSON, {}, CHARACTERS)).toBe(CHARACTERS[0].url);
  });

  it("keeps the initials until the characters load, and for invites", () => {
    expect(memberFace(PERSON, {}, [])).toBeNull();
    expect(memberFace(null, {}, CHARACTERS)).toBeNull();
  });
});
