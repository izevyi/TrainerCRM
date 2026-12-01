import { allowedRegistrationOrigin, limitedJsonBody } from "../../../../lib/server/registration-http";
import { sendPasswordChangedEmail } from "../../../../lib/server/registration-mail";
import { completeTrainerPasswordReset } from "../../../../lib/server/trainer-password-reset";

const HEADERS = { "Cache-Control": "no-store" };

export function createPasswordResetHandler(
  afterResponse: (work: () => Promise<void>) => void,
  complete = completeTrainerPasswordReset,
  send = sendPasswordChangedEmail,
) {
  return async function POST(request: Request): Promise<Response> {
    let token: string;
    let password: string;
    try {
      if (!allowedRegistrationOrigin(request)) throw new Error("INVALID_REQUEST");
      const body = await limitedJsonBody(request);
      if (!body || typeof body !== "object" || Object.keys(body).length !== 2 ||
          !("token" in body) || !("password" in body) ||
          typeof body.token !== "string" || typeof body.password !== "string") {
        throw new Error("INVALID_REQUEST");
      }
      ({ token, password } = body);
    } catch {
      return Response.json({ error: "INVALID_REQUEST" }, { status: 400, headers: HEADERS });
    }

    let result: Awaited<ReturnType<typeof completeTrainerPasswordReset>>;
    try {
      result = await complete(token, password);
    } catch {
      return Response.json({ error: "PASSWORD_RESET_UNAVAILABLE" }, { status: 503, headers: HEADERS });
    }
    if (typeof result === "string") {
      return Response.json({ error: result }, { status: 400, headers: HEADERS });
    }

    const { email } = result;
    const deliveryFailed = () => console.error("TRAINER_PASSWORD_CHANGED_NOTIFICATION_UNAVAILABLE");
    try {
      afterResponse(() => send(email).catch(deliveryFailed));
    } catch {
      // The password transaction already committed.
      deliveryFailed();
    }
    return new Response(null, { status: 204, headers: HEADERS });
  };
}
