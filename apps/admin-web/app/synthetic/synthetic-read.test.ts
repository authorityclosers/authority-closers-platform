import { beforeEach, describe, expect, it, vi } from "vitest";

const adminRead = vi.fn();
vi.mock("../lib/server-api", () => ({
  adminRead: (...args: unknown[]) => adminRead(...args),
}));

const { syntheticRead } = await import("./synthetic-read");
const { normalizeSyntheticIndex } = await import("./synthetic-data");

describe("synthetic reads", () => {
  beforeEach(() => adminRead.mockReset());

  it("reads the folder where it is mounted", async () => {
    adminRead.mockResolvedValueOnce({ ok: true, status: 200, data: "folder" });
    expect(await syntheticRead("?offset=0", normalizeSyntheticIndex)).toEqual({
      ok: true,
      status: 200,
      data: "folder",
    });
    expect(adminRead).toHaveBeenCalledTimes(1);
    expect(adminRead.mock.calls[0]![0]).toBe(
      "/v1/admin/conversation/synthetic?offset=0",
    );
  });

  it("falls back to the sandbox's imported calls only when the folder isn't mounted", async () => {
    adminRead
      .mockResolvedValueOnce({ ok: false, status: 503, error: "not mounted" })
      .mockResolvedValueOnce({ ok: true, status: 200, data: "sandbox" });
    const result = await syntheticRead(
      "/syn-x-J01-C-01",
      normalizeSyntheticIndex,
    );
    expect(result).toMatchObject({ ok: true, data: "sandbox" });
    expect(adminRead.mock.calls[1]![0]).toBe(
      "/v1/admin/conversation/sandbox-calls/syn-x-J01-C-01",
    );
    adminRead.mockResolvedValueOnce({ ok: false, status: 403, error: "no" });
    expect(await syntheticRead("", normalizeSyntheticIndex)).toMatchObject({
      status: 403,
    });
    expect(adminRead).toHaveBeenCalledTimes(3);
  });

  it("labels where each answer came from", () => {
    expect(normalizeSyntheticIndex({ source: "sandbox" }).source).toBe(
      "sandbox",
    );
    expect(normalizeSyntheticIndex({}).source).toBe("folder");
  });
});
