import { expect, it, vi } from "vitest";

import { MOST_DRAWINGS, openDrawing } from "./drawings";

it("closes the oldest over the limit, never the page's first picture", () => {
  const [first, second, third, fourth] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
  const gone = [openDrawing(first, true), openDrawing(second)];
  expect(MOST_DRAWINGS).toBe(2);
  expect(second).not.toHaveBeenCalled();
  gone.push(openDrawing(third));
  expect(second).toHaveBeenCalledTimes(1);
  // One that is closed makes room.
  gone[2]();
  gone.push(openDrawing(fourth));
  expect(first).not.toHaveBeenCalled();
  expect(third).not.toHaveBeenCalled();
  expect(fourth).not.toHaveBeenCalled();
  gone.forEach((close) => close());
});
