import { readFileSync } from "node:fs";
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("node:fs", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("node:fs")>();

  return {
    ...original,
    readFileSync: vi.fn(original.readFileSync),
  };
});

describe("password blocklist runtime safety", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.mocked(readFileSync).mockClear();
  });

  it("fails closed when the dictionary file is missing", async () => {
    const blocklist = await import("./password-blocklist");

    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw Object.assign(
        new Error("Missing dictionary"),
        { code: "ENOENT" },
      );
    });

    expect(() => blocklist.isBlockedTrainerPassword(
      "winter-lantern-copper-7391",
    )).toThrow(blocklist.PasswordBlocklistError);
  });

  it("fails closed when the dictionary is corrupted", async () => {
    const blocklist = await import("./password-blocklist");

    vi.mocked(readFileSync).mockReturnValueOnce(
      Buffer.alloc(128),
    );

    expect(() => blocklist.isBlockedTrainerPassword(
      "winter-lantern-copper-7391",
    )).toThrow(blocklist.PasswordBlocklistError);
  });

  it("recovers after the dictionary becomes available", async () => {
    const blocklist = await import("./password-blocklist");

    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw new Error("Temporary read failure");
    });

    expect(() => blocklist.isBlockedTrainerPassword(
      "12345678",
    )).toThrow(blocklist.PasswordBlocklistError);

    expect(blocklist.isBlockedTrainerPassword(
      "12345678",
    )).toBe(true);

    expect(blocklist.isBlockedTrainerPassword(
      "winter-lantern-copper-7391",
    )).toBe(false);
  });

  it("loads and validates the dictionary only once", async () => {
    const blocklist = await import("./password-blocklist");

    vi.mocked(readFileSync).mockClear();

    for (let i = 0; i < 100; i++) {
      expect(blocklist.isBlockedTrainerPassword(
        "12345678",
      )).toBe(true);

      expect(blocklist.isBlockedTrainerPassword(
        "winter-lantern-copper-7391",
      )).toBe(false);
    }

    expect(readFileSync).toHaveBeenCalledTimes(1);
  });
});
