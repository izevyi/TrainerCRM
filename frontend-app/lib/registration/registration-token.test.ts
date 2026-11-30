import { describe, expect, it } from "vitest";
import { digestRegistrationToken, makeRegistrationToken, validRegistrationPassword } from "./registration-token";

describe("self registration token and password", () => {
  it("generates opaque 256-bit single-use tokens", () => {
    const one=makeRegistrationToken(), two=makeRegistrationToken();
    expect(one).toHaveLength(43);
    expect(two).toHaveLength(43);
    expect(one).not.toBe(two);
    expect(digestRegistrationToken(one)).toHaveLength(32);
    expect(digestRegistrationToken(one)).toEqual(digestRegistrationToken(one));
    expect(digestRegistrationToken(one)).not.toEqual(digestRegistrationToken(two));
    expect(() => digestRegistrationToken("insecure")) .toThrow();
  });
  it("requires at least fifteen Unicode code points", () => {
    expect(validRegistrationPassword("")).toBe(false);
    expect(validRegistrationPassword("abc12345")).toBe(false);
    expect(validRegistrationPassword("violet-river-7")).toBe(false);
    expect(validRegistrationPassword("violet-river-73")).toBe(true);
    expect(validRegistrationPassword("\u044f".repeat(14))).toBe(false);
    expect(validRegistrationPassword("\u044f".repeat(15))).toBe(true);
    expect(validRegistrationPassword("\u{1F642}".repeat(14))).toBe(false);
    expect(validRegistrationPassword("\u{1F642}".repeat(15))).toBe(true);
  });

  it("enforces the UTF-8 byte limit", () => {
    expect(validRegistrationPassword("x".repeat(1024))).toBe(true);
    expect(validRegistrationPassword("x".repeat(1025))).toBe(false);
    expect(validRegistrationPassword("\u{1F642}".repeat(256))).toBe(true);
    expect(validRegistrationPassword("\u{1F642}".repeat(257))).toBe(false);
  });
});
