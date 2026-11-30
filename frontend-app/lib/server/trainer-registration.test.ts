import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hashTrainerPassword,
  verifyTrainerPassword,
} from "../auth/trainer-password";

import type { DatabaseQuery } from "./db";
import { beginTrainerRegistration } from "./trainer-registration";

vi.mock("../registration/legal-versions", () => ({
  validRegistrationLegal: () => true,
}));

const legal = {
  privacy: "test-privacy",
  agreement: "test-agreement",
  consent: "test-consent",
  agreementAccepted: true,
  consentAccepted: true,
} as const;

const password = "registration-test-password";

describe("registration password security", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["0", "16384"],
    ["1", "131072"],
  ])(
    "uses the configured password policy: %s",
    async (flag, cost) => {
      vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", flag);

      const query = vi.fn().mockResolvedValue({
        rowCount: 1,
        rows: [{ created: true }],
      });

      const ticket = await beginTrainerRegistration(
        "trainer@example.com",
        password,
        legal,
        query as unknown as DatabaseQuery,
      );

      expect(ticket?.email).toBe("trainer@example.com");
      expect(ticket?.token).toBeTruthy();
      expect(query).toHaveBeenCalledTimes(1);

      const values = query.mock.calls[0][1];

      expect(values[0]).toBe("trainer@example.com");
      expect(values[1]).toContain(`$N=${cost},r=8,p=1$`);
      expect(values[2]).toBeInstanceOf(Buffer);
      expect(values[2]).toHaveLength(32);

      expect(await verifyTrainerPassword(
        password,
        values[1],
      )).toBe(true);

      expect(JSON.stringify(values)).not.toContain(password);
      expect(JSON.stringify(values)).not.toContain(ticket!.token);
    },
    15000,
  );

  it("rejects registration during password work saturation", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "1");

    const query = vi.fn();

    const first = hashTrainerPassword(
      "first-test-password", "strong",
    );

    const second = hashTrainerPassword(
      "second-test-password", "strong",
    );

    const registration = beginTrainerRegistration(
      "trainer@example.com",
      password,
      legal,
      query as unknown as DatabaseQuery,
    );

    await Promise.all([
      expect(first).resolves.toContain("$N=131072,"),
      expect(second).resolves.toContain("$N=131072,"),
      expect(registration).rejects.toMatchObject({
        code: "UNAVAILABLE",
      }),
    ]);

    expect(query).not.toHaveBeenCalled();

    expect(await hashTrainerPassword(
      password,
    )).toContain("$N=16384,");
  }, 15000);
});

describe("registration password blocklist", () => {
  it.each([
    ["12345678", "INVALID"],
    ["PASSWORD", "INVALID"],
    ["qwerty123", "INVALID"],
    ["пароль123", "INVALID"],
    ["ПАРОЛЬ123", "INVALID"],
    ["TrainerCRM", "INVALID"],
    ["aaaaaaaa", "INVALID"],
    ["violet-river-7", "INVALID"],
    ["123456789012345", "PASSWORD_WEAK"],
    ["a".repeat(15), "PASSWORD_WEAK"],
    ["я".repeat(15), "PASSWORD_WEAK"],
    ["!".repeat(15), "PASSWORD_WEAK"],
  ])("rejects an invalid or blocked password: %s", async (weakPassword, expectedCode) => {
    const query = vi.fn();

    await expect(beginTrainerRegistration(
      "trainer@example.com",
      weakPassword,
      legal,
      query as unknown as DatabaseQuery,
    )).rejects.toMatchObject({
      code: expectedCode,
    });

    expect(query).not.toHaveBeenCalled();
  });

  it("fails closed when the blocklist is unavailable", async () => {
    const blocklist = await import("./password-blocklist");

    const spy = vi.spyOn(
      blocklist,
      "isBlockedTrainerPassword",
    ).mockImplementation(() => {
      throw new blocklist.PasswordBlocklistError();
    });

    const query = vi.fn();

    try {
      await expect(beginTrainerRegistration(
        "trainer@example.com",
        password,
        legal,
        query as unknown as DatabaseQuery,
      )).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });

      expect(query).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("password blocklist resource protection", () => {
  it("never hashes a blocked password", async () => {
    const hashing = await import("../auth/trainer-password");

    const spy = vi.spyOn(
      hashing,
      "hashTrainerPassword",
    );

    const query = vi.fn();

    try {
      await expect(beginTrainerRegistration(
        "trainer@example.com",
        "123456789012345",
        legal,
        query as unknown as DatabaseQuery,
      )).rejects.toMatchObject({
        code: "PASSWORD_WEAK",
      });

      expect(spy).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("never hashes a password when the blocklist is unavailable", async () => {
    const hashing = await import("../auth/trainer-password");
    const blocklist = await import("./password-blocklist");

    const hashSpy = vi.spyOn(
      hashing,
      "hashTrainerPassword",
    );

    const blocklistSpy = vi.spyOn(
      blocklist,
      "isBlockedTrainerPassword",
    ).mockImplementation(() => {
      throw new blocklist.PasswordBlocklistError();
    });

    const query = vi.fn();

    try {
      await expect(beginTrainerRegistration(
        "trainer@example.com",
        password,
        legal,
        query as unknown as DatabaseQuery,
      )).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });

      expect(hashSpy).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    } finally {
      hashSpy.mockRestore();
      blocklistSpy.mockRestore();
    }
  });
});
