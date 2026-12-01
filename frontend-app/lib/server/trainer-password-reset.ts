import { createHash, randomBytes } from "node:crypto";

import { hashTrainerPassword, strongTrainerPasswordHashesEnabled } from "../auth/trainer-password";
import { validRegistrationPassword } from "../registration/registration-token";
import { queryDatabase, type DatabaseQuery } from "./db";
import { isBlockedTrainerPassword } from "./password-blocklist";

const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function digestResetToken(token: string): Buffer | null {
  if (!RESET_TOKEN_PATTERN.test(token)) return null;
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== token) return null;
  return createHash("sha256").update("trainercrm.password-reset.v1\0").update(bytes).digest();
}

async function resetQuery(query: DatabaseQuery, sql: string, values: readonly unknown[]): Promise<boolean> {
  const result = await query<{ ok: boolean }>(sql, values);
  if (result.rowCount !== 1 || typeof result.rows[0]?.ok !== "boolean") {
    throw new Error("PASSWORD_RESET_UNAVAILABLE");
  }
  return result.rows[0].ok;
}

export async function beginTrainerPasswordReset(
  canonicalEmail: string,
  query: DatabaseQuery = queryDatabase,
): Promise<string | null> {
  const token = randomBytes(32).toString("base64url");
  const issued = await resetQuery(query,
    "SELECT authn.begin_trainer_password_reset($1::text, $2::bytea) AS ok",
    [canonicalEmail, digestResetToken(token)]);
  return issued ? token : null;
}

type ResetResult = { email: string } | "INVALID_TOKEN" | "PASSWORD_INVALID" | "PASSWORD_WEAK";

export async function completeTrainerPasswordReset(
  token: string,
  password: string,
  query: DatabaseQuery = queryDatabase,
): Promise<ResetResult> {
  const digest = digestResetToken(token);
  if (!digest) return "INVALID_TOKEN";
  if (!validRegistrationPassword(password)) return "PASSWORD_INVALID";
  if (isBlockedTrainerPassword(password)) return "PASSWORD_WEAK";

  // Avoid expensive hashing for unusable links. Completion checks validity
  // again in its transaction, since another request can use the link first.
  if (!(await resetQuery(query, "SELECT authn.trainer_password_reset_is_usable($1::bytea) AS ok", [digest]))) {
    return "INVALID_TOKEN";
  }
  const hash = await hashTrainerPassword(password, strongTrainerPasswordHashesEnabled() ? "strong" : "legacy");
  const result = await query<{ email: string | null }>(
    "SELECT authn.complete_trainer_password_reset($1::bytea, $2::text) AS email", [digest, hash]);
  const email = result.rows[0]?.email;
  if (result.rowCount !== 1 || (email !== null && typeof email !== "string")) {
    throw new Error("PASSWORD_RESET_UNAVAILABLE");
  }
  return email ? { email } : "INVALID_TOKEN";
}
