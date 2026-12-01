import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseQuery } from "./db";
import { completeTrainerPasswordReset } from "./trainer-password-reset";

const email = "trainer@example.invalid";
const password = "copper-glacier-sunset-7345";

afterEach(() => vi.unstubAllEnvs());

describe("reset password hash profile", () => {
  it("preserves the existing strong profile when the rollout flag is off", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "0");
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ strong: true }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ email }] });

    await expect(completeTrainerPasswordReset(
      randomBytes(32).toString("base64url"), password, query as DatabaseQuery,
    )).resolves.toEqual({ email });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1][1]).toMatch(/^\$scrypt\$v=1\$N=131072,/);
  });

  it("retries at the stronger cost when a concurrent login rehashes the password", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "0");
    const conflict = Object.assign(new Error("PASSWORD_RESET_REQUIRES_STRONG_HASH"), { code: "P0001" });
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ strong: false }] })
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ email }] });

    await expect(completeTrainerPasswordReset(
      randomBytes(32).toString("base64url"), password, query as DatabaseQuery,
    )).resolves.toEqual({ email });
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[1][1][1]).toMatch(/^\$scrypt\$v=1\$N=16384,/);
    expect(query.mock.calls[2][1][1]).toMatch(/^\$scrypt\$v=1\$N=131072,/);
  });
});
