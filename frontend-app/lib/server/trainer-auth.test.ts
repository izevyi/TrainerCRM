import { afterEach, describe, expect, it, vi } from "vitest";

import { hashTrainerPassword } from "../auth/trainer-password";
import { generateTrainerSessionToken } from "../auth/trainer-session-token";
import type { DatabaseQuery } from "./db";
import {
  TrainerAuthError,
  loginTrainer,
  resolveTrainerSession,
  revokeTrainerSession,
} from "./trainer-auth";

const IDs = {
  trainer: "11111111-1111-4111-8111-111111111111",
  identity: "22222222-2222-4222-8222-222222222222",
  tenant: "33333333-3333-4333-8333-333333333333",
  session: "44444444-4444-4444-8444-444444444444",
};
const rejectedLoginQuery = "SELECT authn.record_rejected_trainer_login()";
const changedAt = "2026-11-01 07:00:00.123456+07";
const resolvePasswordQuery = `SELECT trainer_subject_id, email_identity_id, tenant_id, password_hash,
              password_changed_at::text AS password_changed_at
         FROM authn.resolve_trainer_password($1::text)`;

function sessionRow() {
  return {
    session_id: IDs.session, trainer_subject_id: IDs.trainer,
    email_identity_id: IDs.identity, tenant_id: IDs.tenant,
    created_at: changedAt, idle_expires_at: "2026-12-01T00:00:00.000Z",
    absolute_expires_at: "2027-05-01T00:00:00.000Z",
  };
}

describe("trainer authentication service", () => {

  it("verifies the password before creating a parameterized digest-only session", async () => {
    const passwordHash = await hashTrainerPassword("correct horse");
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        trainer_subject_id: IDs.trainer, email_identity_id: IDs.identity,
        tenant_id: IDs.tenant, password_hash: passwordHash,
        password_changed_at: changedAt,
      }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [sessionRow()] }) as unknown as DatabaseQuery;

    const result = await loginTrainer(" Trainer@EXAMPLE.com ", "correct horse", query);

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.trainerId).toBe(IDs.trainer);
    expect(query).toHaveBeenNthCalledWith(1,
      resolvePasswordQuery, ["trainer@example.com"]);
    expect(query).toHaveBeenNthCalledWith(2,
      "SELECT * FROM authn.create_trainer_session($1::uuid, $2::timestamptz, $3::bytea)",
      [IDs.trainer, changedAt, expect.any(Buffer)]);
    expect((query as unknown as ReturnType<typeof vi.fn>).mock.calls[1][2]).toBeUndefined();
  });

  it("preserves PostgreSQL timestamp precision when creating the session", async () => {
    const passwordHash = await hashTrainerPassword("correct horse");
    const postgresTimestamp = "2026-11-01 07:00:00.987654+07";
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [{
        trainer_subject_id: IDs.trainer, email_identity_id: IDs.identity,
        tenant_id: IDs.tenant, password_hash: passwordHash,
        password_changed_at: postgresTimestamp,
      }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [sessionRow()] }) as unknown as DatabaseQuery;

    await loginTrainer("trainer@example.com", "correct horse", query);

    expect(query).toHaveBeenNthCalledWith(1, resolvePasswordQuery, ["trainer@example.com"]);
    expect(query).toHaveBeenNthCalledWith(2,
      "SELECT * FROM authn.create_trainer_session($1::uuid, $2::timestamptz, $3::bytea)",
      [IDs.trainer, postgresTimestamp, expect.any(Buffer)]);
    expect(new Date(postgresTimestamp).toISOString()).toBe("2026-11-01T00:00:00.987Z");
  });

  it("uses a generic failure and never creates a session for a wrong password", async () => {
    const passwordHash = await hashTrainerPassword("right password");
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{
      trainer_subject_id: IDs.trainer, email_identity_id: IDs.identity,
      tenant_id: IDs.tenant, password_hash: passwordHash, password_changed_at: changedAt,
    }] }) as unknown as DatabaseQuery;
    await expect(loginTrainer("trainer@example.com", "wrong", query))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, resolvePasswordQuery, ["trainer@example.com"]);
    expect(query).toHaveBeenNthCalledWith(2, rejectedLoginQuery);
  });

  it("records the same anonymous rejection for an unknown account and skips malformed email", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }) as unknown as DatabaseQuery;
    await expect(loginTrainer("nobody@example.com", "password", query))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(query).toHaveBeenNthCalledWith(2, rejectedLoginQuery);
    await expect(loginTrainer("bad email", "password", query))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("returns a generic unavailable error if a credential rejection cannot be recorded", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockRejectedValueOnce(new Error("private audit error")) as unknown as DatabaseQuery;
    await expect(loginTrainer("nobody@example.com", "wrong", query))
      .rejects.toMatchObject({ code: "UNAVAILABLE", message: "UNAVAILABLE" });
    expect(query).toHaveBeenNthCalledWith(2, rejectedLoginQuery);
  });

  it("maps database errors to unavailable without leaking their message", async () => {
    const query = vi.fn().mockRejectedValue(new Error("postgresql://secret hash token")) as unknown as DatabaseQuery;
    const error = await loginTrainer("trainer@example.com", "password", query).catch((value) => value);
    expect(error).toBeInstanceOf(TrainerAuthError);
    expect(error).toMatchObject({ code: "UNAVAILABLE", message: "UNAVAILABLE" });
  });

  it("resolves valid sessions and rejects invalid, expired or malformed ones", async () => {
    const token = generateTrainerSessionToken();
    const valid = vi.fn().mockResolvedValue({ rowCount: 1, rows: [sessionRow()] }) as unknown as DatabaseQuery;
    await expect(resolveTrainerSession(token, valid)).resolves.toMatchObject({ trainerId: IDs.trainer });
    expect((valid as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1][0]).toBeInstanceOf(Buffer);

    const expired = vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }) as unknown as DatabaseQuery;
    await expect(resolveTrainerSession(token, expired)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(resolveTrainerSession("malformed", valid)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("revokes using only a token digest", async () => {
    const token = generateTrainerSessionToken();
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ revoked: true }] }) as unknown as DatabaseQuery;
    await revokeTrainerSession(token, query);
    expect(query).toHaveBeenCalledWith(
      "SELECT authn.revoke_trainer_session($1::bytea) AS revoked", [expect.any(Buffer)]);
    expect(JSON.stringify((query as unknown as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(token);
  });
});


describe("optional password rehash", () => {
  const strongHash =
    "$scrypt$v=1$N=131072,r=8,p=1$AAECAwQFBgcICQoLDA0ODw$8lwah1tlKW3WvebaeL7iGP_iQYf0FKUz96nvBvV2Oyk";

  const rehashQuery =
    "SELECT * FROM authn.create_trainer_session_with_rehash($1::uuid, $2::timestamptz, $3::text, $4::text, $5::bytea)";

  const normalQuery =
    "SELECT * FROM authn.create_trainer_session($1::uuid, $2::timestamptz, $3::bytea)";

  function credential(hash: string, timestamp = changedAt) {
    return {
      rowCount: 1,
      rows: [{
        trainer_subject_id: IDs.trainer,
        email_identity_id: IDs.identity,
        tenant_id: IDs.tenant,
        password_hash: hash,
        password_changed_at: timestamp,
      }],
    };
  }

  afterEach(() => vi.unstubAllEnvs());

  it("keeps legacy credentials unchanged when disabled", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "0");

    const legacy = await hashTrainerPassword("test-password");

    const query = vi.fn()
      .mockResolvedValueOnce(credential(legacy))
      .mockResolvedValueOnce({
        rowCount: 1, rows: [sessionRow()],
      }) as unknown as DatabaseQuery;

    await loginTrainer("trainer@example.com", "test-password", query);

    expect(query).toHaveBeenNthCalledWith(
      2, normalQuery,
      [IDs.trainer, changedAt, expect.any(Buffer)],
    );
  }, 15000);

  it("atomically upgrades a legacy hash when enabled", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "1");

    const legacy = await hashTrainerPassword("test-password");

    const query = vi.fn()
      .mockResolvedValueOnce(credential(legacy))
      .mockResolvedValueOnce({
        rowCount: 1, rows: [sessionRow()],
      }) as unknown as DatabaseQuery;

    await loginTrainer("trainer@example.com", "test-password", query);

    expect(query).toHaveBeenNthCalledWith(
      2, rehashQuery,
      [
        IDs.trainer,
        changedAt,
        legacy,
        expect.stringContaining("$N=131072,r=8,p=1$"),
        expect.any(Buffer),
      ],
    );

    const calls = (query as unknown as ReturnType<typeof vi.fn>).mock.calls;

    const { verifyTrainerPassword } = await import("../auth/trainer-password");

    expect(await verifyTrainerPassword(
      "test-password", calls[1][1][3],
    )).toBe(true);

    expect(JSON.stringify(calls)).not.toContain("test-password");
  }, 15000);

  it("does not rewrite an already strong hash", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "1");

    const query = vi.fn()
      .mockResolvedValueOnce(credential(strongHash))
      .mockResolvedValueOnce({
        rowCount: 1, rows: [sessionRow()],
      }) as unknown as DatabaseQuery;

    await loginTrainer(
      "trainer@example.com",
      "compatibility-test-password",
      query,
    );

    expect(query).toHaveBeenNthCalledWith(
      2, normalQuery,
      [IDs.trainer, changedAt, expect.any(Buffer)],
    );
  }, 15000);

  it("rechecks fresh credentials after a rehash conflict", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "1");

    const legacy = await hashTrainerPassword(
      "compatibility-test-password",
    );

    const query = vi.fn()
      .mockResolvedValueOnce(credential(legacy))
      .mockRejectedValueOnce(Object.assign(
        new Error("TRAINER_REHASH_CONFLICT"),
        { code: "P0001" },
      ))
      .mockResolvedValueOnce(credential(strongHash))
      .mockResolvedValueOnce({
        rowCount: 1, rows: [sessionRow()],
      }) as unknown as DatabaseQuery;

    await expect(loginTrainer(
      "trainer@example.com",
      "compatibility-test-password",
      query,
    )).resolves.toMatchObject({
      trainerId: IDs.trainer,
    });

    expect(query).toHaveBeenCalledTimes(4);
    expect(query).toHaveBeenNthCalledWith(
      3, resolvePasswordQuery, ["trainer@example.com"],
    );
    expect(query).toHaveBeenNthCalledWith(
      4, normalQuery,
      [IDs.trainer, changedAt, expect.any(Buffer)],
    );
  }, 15000);

  it("rejects an old password after a concurrent password change", async () => {
    vi.stubEnv("TRAINERCRM_STRONG_PASSWORD_HASHES", "1");

    const legacy = await hashTrainerPassword("old-password");

    const query = vi.fn()
      .mockResolvedValueOnce(credential(legacy))
      .mockRejectedValueOnce(Object.assign(
        new Error("TRAINER_REHASH_CONFLICT"),
        { code: "P0001" },
      ))
      .mockResolvedValueOnce(credential(
        strongHash,
        "2026-11-02 07:00:00.123456+07",
      )) as unknown as DatabaseQuery;

    await expect(loginTrainer(
      "trainer@example.com", "old-password", query,
    )).rejects.toMatchObject({
      code: "INVALID_CREDENTIALS",
    });

    expect(query).toHaveBeenCalledTimes(4);
    expect(query).toHaveBeenNthCalledWith(3, resolvePasswordQuery, ["trainer@example.com"]);
    expect(query).toHaveBeenNthCalledWith(4, rejectedLoginQuery);
  }, 15000);
});
