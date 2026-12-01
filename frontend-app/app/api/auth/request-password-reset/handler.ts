import { normalizeEmailV1 } from "../../../../lib/auth/email-invitations";
import { allowedRegistrationOrigin, limitedJsonBody } from "../../../../lib/server/registration-http";
import { sendPasswordResetEmail } from "../../../../lib/server/registration-mail";
import { allowPasswordResetRequest } from "../../../../lib/server/registration-rate-limit";
import {
  beginTrainerPasswordReset,
  markTrainerPasswordResetDelivered,
} from "../../../../lib/server/trainer-password-reset";

const HEADERS = { "Cache-Control": "no-store" };

export function createPasswordResetRequestHandler(
  afterResponse: (work: () => Promise<void>) => void,
  rate = allowPasswordResetRequest,
  begin = beginTrainerPasswordReset,
  send = sendPasswordResetEmail,
  markDelivered = markTrainerPasswordResetDelivered,
) {
  return async function POST(request: Request): Promise<Response> {
    let email: string;
    try {
      if (!allowedRegistrationOrigin(request)) throw new Error("INVALID_REQUEST");
      const body = await limitedJsonBody(request);
      if (!body || typeof body !== "object" || Object.keys(body).length !== 1 ||
          !("email" in body) || typeof body.email !== "string") {
        throw new Error("INVALID_REQUEST");
      }
      email = normalizeEmailV1(body.email);
    } catch {
      return Response.json({ error: "INVALID_REQUEST" }, { status: 400, headers: HEADERS });
    }

    try {
      if (await rate(request, email)) {
        // Account lookup, SMTP and their errors must never affect timing or
        // status of the public response that acknowledges the request.
        afterResponse(async () => {
          try {
            const token = await begin(email);
            if (!token) return;
            await send(email, token);
            await markDelivered(token);
          } catch {
            console.error("TRAINER_PASSWORD_RESET_DELIVERY_UNAVAILABLE");
          }
        });
      }
      return Response.json({ status: "CHECK_EMAIL" }, { status: 202, headers: HEADERS });
    } catch {
      return Response.json({ error: "PASSWORD_RESET_UNAVAILABLE" }, { status: 503, headers: HEADERS });
    }
  };
}
