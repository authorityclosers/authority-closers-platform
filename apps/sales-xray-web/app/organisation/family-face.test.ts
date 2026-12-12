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

  it("shows initials without a photo: no face is given as a default", () => {
    // The animals out (owner, 12 Dec 2026): a face is only the person's own pick.
    expect(memberFace(PERSON, {}, CHARACTERS)).toBeNull();
  });

  it("keeps the initials until the characters load, and for invites", () => {
    expect(memberFace(PERSON, {}, [])).toBeNull();
    expect(memberFace(null, {}, CHARACTERS)).toBeNull();
  });
});
