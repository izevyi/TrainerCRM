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
