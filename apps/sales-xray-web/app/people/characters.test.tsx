import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  CHARACTERS_PATH,
  characterFor,
  readCharacters,
  resetCharactersForTests,
} from "./characters";
import { PersonAvatar } from "./person-avatar";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The animals out (owner, 12 Dec 2026): a face is only ever a person's own
// pick, which arrives as their photo; without one, initials. Never a face
// picked from an id or a name.
const url = (key: string) => `${CHARACTERS_PATH}/${key}?v=0123abcd`;

let root: Root;
let host: HTMLDivElement;
const fetched = vi.fn();

beforeEach(() => {
  resetCharactersForTests();
  fetched.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", async (address: string) => {
    fetched(address);
    return Response.json({
      characters: [
        {
          key: "face-crew",
          label: "Short hair",
          url: url("face-crew"),
          kind: "person",
        },
        // An older server's animals, a retired one and anything not ours: left out.
        { key: "fox", label: "Fox", url: url("fox") },
        { key: "owl", label: "Owl", url: url("owl"), kind: "animal" },
        { key: "panda", label: "Panda", url: url("panda"), kind: "retired" },
        {
          key: "x",
          label: "x",
          url: "https://elsewhere.example/x.webp",
          kind: "person",
        },
      ],
    });
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("keeps only the faces a person can pick, never an animal", async () => {
  expect(await readCharacters()).toEqual([
    {
      key: "face-crew",
      label: "Short hair",
      url: url("face-crew"),
      kind: "person",
    },
  ]);
});

it("gives nobody a default face", async () => {
  const list = await readCharacters();
  for (const person of [
    "0000000a-0000-4000-8000-000000000000",
    "ffffffff-0000-4000-8000-000000000000",
  ])
    expect(characterFor(person, list)).toBeNull();
});

const pictures = () =>
  [...host.querySelectorAll("img")].map((img) => img.getAttribute("src"));

it("shows a photo, else initials, and reads no list for it", async () => {
  await act(async () =>
    root.render(
      <>
        <PersonAvatar
          personId="0000000a-0000-4000-8000-000000000000"
          name="Asha Fictional"
          size={40}
        />
        <PersonAvatar
          personId="00000001-0000-4000-8000-000000000000"
          name="Meera Fictional"
          photoUrl="/v1/people/00000001-0000-4000-8000-000000000000/photo?v=1"
          size={40}
        />
      </>,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
  expect(fetched).not.toHaveBeenCalled();
  expect(pictures()).toEqual([
    "/v1/people/00000001-0000-4000-8000-000000000000/photo?v=1",
  ]);
  expect(host.textContent).toBe("AF");
});

it("keeps initials without a person", async () => {
  await act(async () =>
    root.render(<PersonAvatar personId={null} name="No owner" size={40} />),
  );
  expect(fetched).not.toHaveBeenCalled();
  expect(host.textContent).toBe("NO");
});
