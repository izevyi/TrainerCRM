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

export async function beginTrainerPasswordReset(
  canonicalEmail: string,
  query: DatabaseQuery = queryDatabase,
): Promise<string | null> {
  const token = randomBytes(32).toString("base64url");
  const result = await query<{ ok: boolean }>(
    "SELECT authn.begin_trainer_password_reset($1::text, $2::bytea) AS ok",
    [canonicalEmail, digestResetToken(token)]);
  const issued = result.rows[0]?.ok;
  if (result.rowCount !== 1 || typeof issued !== "boolean") throw new Error("PASSWORD_RESET_UNAVAILABLE");
  return issued ? token : null;
}

export async function markTrainerPasswordResetDelivered(
  token: string,
  query: DatabaseQuery = queryDatabase,
): Promise<void> {
  const digest = digestResetToken(token);
  if (!digest) throw new Error("PASSWORD_RESET_UNAVAILABLE");
  await query("SELECT authn.mark_trainer_password_reset_delivered($1::bytea)", [digest]);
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
  const preflight = await query<{ strong: boolean | null }>(
    "SELECT authn.trainer_password_reset_requires_strong_hash($1::bytea) AS strong", [digest]);
  const requiresStrong = preflight.rows[0]?.strong;
  if (preflight.rowCount !== 1 || (requiresStrong !== null && typeof requiresStrong !== "boolean")) {
    throw new Error("PASSWORD_RESET_UNAVAILABLE");
  }
  if (requiresStrong === null) return "INVALID_TOKEN";

  async function complete(strong: boolean): Promise<ResetResult> {
    const hash = await hashTrainerPassword(password, strong ? "strong" : "legacy");
    const result = await query<{ email: string | null }>(
      "SELECT authn.complete_trainer_password_reset($1::bytea, $2::text) AS email", [digest, hash]);
    const email = result.rows[0]?.email;
    if (result.rowCount !== 1 || (email !== null && typeof email !== "string")) {
      throw new Error("PASSWORD_RESET_UNAVAILABLE");
    }
    return email ? { email } : "INVALID_TOKEN";
  }

  const strong = requiresStrong || strongTrainerPasswordHashesEnabled();
  try {
    return await complete(strong);
  } catch (error) {
    // Login may rehash the password in between the two queries.
    if (!strong && error instanceof Error && "code" in error &&
        error.code === "P0001" && error.message === "PASSWORD_RESET_REQUIRES_STRONG_HASH") {
      return complete(true);
    }
    throw error;
  }
}
