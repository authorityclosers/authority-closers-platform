// @vitest-environment happy-dom
import { act, Component, type ReactNode, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { late } from "./late";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const draw = (what: ReactNode) => act(() => root.render(what));
const tap = () => act(() => host.querySelector("button")!.click());

function Sheet({ name }: { name: string }) {
  return <p>Sheet of {name}</p>;
}

/** A module on its way: `come` brings it, `lose` drops the connection. */
function onItsWay() {
  const asked: { come: () => void; lose: (cause: Error) => void }[] = [];
  const load = vi.fn(
    () =>
      new Promise<typeof Sheet>((resolve, reject) => {
        asked.push({ come: () => resolve(Sheet), lose: reject });
      }),
  );
  return { asked, load };
}

describe("a part whose code loads apart from its page", () => {
  it("is drawn in the same moment when its code is here", async () => {
    const { asked, load } = onItsWay();
    const Part = late(load);
    const here = Part.load();
    asked[0]!.come();
    await here;
    // No waiting between the tap and the sheet.
    draw(<Part name="Asha" />);
    expect(host.textContent).toBe("Sheet of Asha");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("holds its place until its code comes", async () => {
    const { asked, load } = onItsWay();
    const Part = late(load, () => <p>Room</p>);
    draw(<Part name="Asha" />);
    expect(host.textContent).toBe("Room");
    await act(async () => asked[0]!.come());
    expect(host.textContent).toBe("Sheet of Asha");
  });

  it("leaves the page around it on screen while it comes", async () => {
    const { asked, load } = onItsWay();
    const Part = late(load);
    const outline = vi.fn(() => null);
    const Outline = outline;
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          {open ? <Part name="Asha" /> : null}
        </>
      );
    }
    draw(
      <Suspense fallback={<Outline />}>
        <Page />
      </Suspense>,
    );
    tap();
    expect(host.querySelector("button")!.style.display).toBe("");
    await act(async () => asked[0]!.come());
    expect(host.textContent).toBe("OpenSheet of Asha");
    expect(outline).not.toHaveBeenCalled();
  });

  it("asks again at the tap when it could not be fetched before", async () => {
    const { asked, load } = onItsWay();
    const Part = late(load);
    const early = Part.load();
    asked[0]!.lose(new Error("offline"));
    await early;
    draw(<Part name="Asha" />);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => asked[1]!.come());
    expect(host.textContent).toBe("Sheet of Asha");
  });

  it("says so when it cannot come, and Try again asks for it again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    class Screen extends Component<
      { children: ReactNode },
      { cause: Error | null }
    > {
      override state = { cause: null as Error | null };
      static getDerivedStateFromError(cause: Error) {
        return { cause };
      }
      override render() {
        return this.state.cause ? (
          <button onClick={() => this.setState({ cause: null })}>
            {this.state.cause.message}
          </button>
        ) : (
          this.props.children
        );
      }
    }
    const { asked, load } = onItsWay();
    const Part = late(load);
    draw(
      <Screen>
        <Part name="Asha" />
      </Screen>,
    );
    await act(async () => asked[0]!.lose(new Error("offline")));
    expect(host.textContent).toBe("offline");
    tap();
    await act(async () => asked[1]!.come());
    expect(host.textContent).toBe("Sheet of Asha");
  });

  it("is not drawn on the server, only its room", async () => {
    const Part = late(
      () => Promise.resolve(Sheet),
      () => <p>Room</p>,
    );
    await Part.load();
    expect(renderToString(<Part name="Asha" />)).toBe("<p>Room</p>");
  });

  it("paints its place first where asked, then the part, once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) =>
      frames.push(run),
    );
    try {
      let drawn = 0;
      const Part = late(
        () =>
          Promise.resolve(({ name }: { name: string }) => {
            drawn += 1;
            return <p>Sheet of {name}</p>;
          }),
        () => <p>Room</p>,
        ({ name }) => name !== "beside",
      );
      await Part.load();
      draw(<Part name="Asha" />);
      // The tap's own frame: the big part is not drawn in it.
      expect(host.textContent).toBe("Room");
      expect(drawn).toBe(0);
      act(() => frames.forEach((run) => run(0)));
      expect(drawn).toBe(0);
      act(() => void vi.advanceTimersByTime(0));
      expect(host.textContent).toBe("Sheet of Asha");
      // Another lead in the same place: no outline in between.
      draw(<Part name="Ravi" />);
      expect(host.textContent).toBe("Sheet of Ravi");
      draw(null);
      draw(<Part name="beside" />);
      expect(host.textContent).toBe("Sheet of beside");
    } finally {
      vi.useRealTimers();
    }
  });

  it("comes though no frame does (the app out of sight)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    try {
      const Part = late(
        () => Promise.resolve(Sheet),
        () => <p>Room</p>,
        () => true,
      );
      await Part.load();
      draw(<Part name="Asha" />);
      act(() => void vi.advanceTimersByTime(300));
      expect(host.textContent).toBe("Sheet of Asha");
    } finally {
      vi.useRealTimers();
    }
  });
});
