import { describe, expect, it } from "vitest";
import { allowedRegistrationOrigin } from "./registration-http";

function check(
  target: string,
  origin: string | undefined,
  environment = "development",
) {
  const request = new Request(
    target + "/api/auth/register",
    {
      method: "POST",
      headers: origin ? { Origin: origin } : {},
    },
  );

  return allowedRegistrationOrigin(request, {
    NODE_ENV: environment,
  });
}

describe("registration origin security", () => {
  const localhost = "http://localhost:33021";
  const loopback = "http://127.0.0.1:33021";

  it("accepts the exact local origin", () => {
    expect(check(localhost, localhost)).toBe(true);
    expect(check(loopback, loopback)).toBe(true);
  });

  it("accepts local aliases on the same port", () => {
    expect(check(localhost, loopback)).toBe(true);
    expect(check(loopback, localhost)).toBe(true);
  });

  it.each([
    "http://127.0.0.1:33022",
    "http://localhost:33022",
    "https://127.0.0.1:33021",
    "http://localhost.example.com:33021",
    "http://192.168.1.10:33021",
    "http://127.0.0.1:33021/path",
    "http://user@127.0.0.1:33021",
    "null",
    "invalid-origin",
  ])("rejects an invalid development origin: %s", (origin) => {
    expect(check(localhost, origin)).toBe(false);
  });

  it("does not enable aliases outside development", () => {
    expect(check(localhost, loopback, "test")).toBe(false);
  });

  it("does not extend the exception to external hosts", () => {
    expect(check(
      "http://example.com:33021",
      loopback,
    )).toBe(false);
  });

  it("preserves the production origin restriction", () => {
    expect(check(
      localhost,
      "https://trainer-crm.ru",
      "production",
    )).toBe(true);

    expect(check(
      localhost,
      localhost,
      "production",
    )).toBe(false);

    expect(check(
      localhost,
      loopback,
      "production",
    )).toBe(false);

    expect(check(
      localhost,
      "https://example.com",
      "production",
    )).toBe(false);
  });

  it("preserves non-browser request handling", () => {
    expect(check(localhost, undefined)).toBe(true);

    expect(check(
      localhost, undefined, "production",
    )).toBe(true);
  });
});
