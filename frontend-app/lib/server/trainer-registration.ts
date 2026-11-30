import { validRegistrationLegal, type RegistrationLegal } from "../registration/legal-versions";
import { normalizeEmailV1 } from "../auth/email-invitations";
import {
  hashTrainerPassword,
  strongTrainerPasswordHashesEnabled,
} from "../auth/trainer-password";
import { digestRegistrationToken, makeRegistrationToken, validRegistrationPassword } from "../registration/registration-token";
import { queryDatabase, type DatabaseQuery } from "./db";
import { isBlockedTrainerPassword } from "./password-blocklist";

export class RegistrationError extends Error {
  constructor(readonly code: "INVALID" | "UNAVAILABLE" | "PASSWORD_WEAK") {
    super(code);
    this.name = "RegistrationError";
  }
}

export type RegistrationTicket = Readonly<{ email: string; token: string }>|null;

export async function beginTrainerRegistration(
  email: string,
  password: string,
  legal: RegistrationLegal,
  query: DatabaseQuery = queryDatabase,
): Promise<RegistrationTicket> {
  let canonical: string;
  try {
    canonical = normalizeEmailV1(email);
    if (!validRegistrationPassword(password) || !validRegistrationLegal(legal)) throw new Error("PASSWORD_INVALID");
  } catch { throw new RegistrationError("INVALID"); }

  let blocked: boolean;

  try {
    blocked = isBlockedTrainerPassword(password);
  } catch {
    throw new RegistrationError("UNAVAILABLE");
  }

  if (blocked) {
    throw new RegistrationError("PASSWORD_WEAK");
  }

  try {
    const passwordHash = await hashTrainerPassword(
      password,
      strongTrainerPasswordHashesEnabled()
        ? "strong"
        : "legacy",
    );
    const token = makeRegistrationToken();
    const result = await query<{ created: boolean }>(
      "SELECT authn.begin_trainer_registration($1::text,$2::text,$3::bytea,$4::text,$5::text,$6::text) AS created",
      [canonical,passwordHash,digestRegistrationToken(token),legal.privacy,legal.agreement,legal.consent],
    );
    if (result.rowCount !== 1 || typeof result.rows[0]?.created !== "boolean") {
      throw new Error("REGISTRATION_DB_RESULT_INVALID");
    }
    return result.rows[0].created ? { email: canonical, token } : null;
  } catch { throw new RegistrationError("UNAVAILABLE"); }
}

export async function verifyTrainerRegistration(
  token: string,
  query: DatabaseQuery = queryDatabase,
): Promise<boolean> {
  let digest: Buffer;
  try { digest = digestRegistrationToken(token); }
  catch { throw new RegistrationError("INVALID"); }
  try {
    const result = await query<{ trainer_id: string; tenant_id: string }>(
      "SELECT trainer_id,tenant_id FROM authn.complete_trainer_registration($1::bytea)",
      [digest],
    );
    return result.rowCount === 1 && !!result.rows[0]?.trainer_id && !!result.rows[0]?.tenant_id;
  } catch { throw new RegistrationError("UNAVAILABLE"); }
}
