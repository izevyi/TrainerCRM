import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_VERSIONS } from "../../../../lib/registration/legal-versions";
import { createRegisterHandler } from "./handler";
import {
  beginTrainerRegistration,
  RegistrationError,
} from "../../../../lib/server/trainer-registration";
import type { DatabaseQuery } from "../../../../lib/server/db";

const begin = vi.fn();
const rate = vi.fn();
const send = vi.fn();
const POST = createRegisterHandler(begin, rate, send);
const legal = { ...LEGAL_VERSIONS, agreementAccepted:true, consentAccepted:true };
function request(input: Record<string, unknown>, withLegal = true) {
  return new Request("http://localhost/api/auth/register", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(withLegal ? { legal, ...input } : input) });
}

describe("POST /api/auth/register", () => {
  beforeEach(() => {
    vi.stubEnv("TRAINERCRM_REGISTRATION_MODE", "public");
    begin.mockReset(); rate.mockReset().mockResolvedValue(true); send.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
  it("rejects draft registration in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}))).status).toBe(503);
    expect(begin).not.toHaveBeenCalled();
  });
  it("rejects missing, false, or stale legal acknowledgements", async () => {
    const base = {email:"trainer@example.com",password:"winter-lantern-copper-7391"};
    for (const value of [undefined, null, {...legal, agreementAccepted:false}, {...legal, consentAccepted:false}, {...legal, consent:"obsolete"}, {...legal, extra:true}]) {
      const response = await POST(request({...base, legal:value}, false));
      expect(response.status).toBe(400);
    }
    expect(begin).not.toHaveBeenCalled();
    expect(rate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("defaults closed when registration mode is absent", async () => {
    vi.stubEnv("TRAINERCRM_REGISTRATION_MODE", "");
    const response = await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(response.status).toBe(503);
    expect(begin).not.toHaveBeenCalled();
    expect(rate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("only permits the preapproved pilot mailbox", async () => {
    vi.stubEnv("TRAINERCRM_REGISTRATION_MODE", "pilot");
    vi.stubEnv("TRAINERCRM_REGISTRATION_PILOT_EMAIL", "Test.Trainer@example.com");
    const denied = await POST(request({email:"someone@example.com",password:"winter-lantern-copper-7391"}));
    expect(denied.status).toBe(503);
    expect(begin).not.toHaveBeenCalled();
    expect(rate).not.toHaveBeenCalled();
    const allowed = await POST(request({email:"test.trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(allowed.status).toBe(202);
    expect(begin).toHaveBeenCalledWith("test.trainer@example.com","winter-lantern-copper-7391",legal);
  });
  it("enqueues a confirmation and never returns the token", async () => {
    begin.mockResolvedValue({email:"trainer@example.com",token:"X".repeat(43)});
    const res = await POST(request({email:"Trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(res.status).toBe(202);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({status:"CHECK_EMAIL"});
    expect(begin).toHaveBeenCalledWith("trainer@example.com","winter-lantern-copper-7391",legal);
    expect(send).toHaveBeenCalledWith("trainer@example.com","X".repeat(43));
  });
  it("responds identically when an email is registered or in cooldown", async () => {
    begin.mockResolvedValue(null);
    const res = await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({status:"CHECK_EMAIL"});
    expect(send).not.toHaveBeenCalled();
  });
  it.each(["short", "1234567", "abc12345", "violet-river-7"])("rejects a short password", async (password) => {
    const res=await POST(request({email:"trainer@example.com",password}));
    expect(res.status).toBe(400);
    expect(begin).not.toHaveBeenCalled();
  });
  it("accepts exactly fifteen characters at the API validation boundary", async () => {
    begin.mockResolvedValue(null);
    const response = await POST(request({
      email: "trainer@example.com",
      password: "violet-river-73",
    }));
    expect(response.status).toBe(202);
    expect(begin).toHaveBeenCalledWith(
      "trainer@example.com", "violet-river-73", legal,
    );
  });

  it("rejects oversized and extraneous request fields", async () => {
    const tooLarge = new Request("http://localhost/api/auth/register", {method:"POST",headers:{"Content-Type":"application/json"},body:"x".repeat(4097)});
    expect((await POST(tooLarge)).status).toBe(400);
    expect((await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391",role:"admin"}))).status).toBe(400);
  });
  it("rate limits in DB and fails closed on unavailable database", async () => {
    rate.mockResolvedValueOnce(false);
    expect((await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}))).status).toBe(429);
    rate.mockRejectedValue(new Error("secret database failure"));
    const response = await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });

  it.each(["123456789012345", "я".repeat(15)])(
    "rejects a weak password through the real registration service: %s",
    async (password) => {
      const query = vi.fn();

      const actualPOST = createRegisterHandler(
        (email, candidate, legal) => beginTrainerRegistration(
          email,
          candidate,
          legal,
          query as unknown as DatabaseQuery,
        ),
        rate,
        send,
      );

      const response = await actualPOST(request({
        email: "trainer@example.com",
        password,
      }));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "PASSWORD_WEAK",
      });

      expect(response.headers.get("cache-control"))
        .toBe("no-store");

      expect(response.headers.get("set-cookie"))
        .toBeNull();

      expect(rate).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("returns 503 when password verification is unavailable", async () => {
    begin.mockRejectedValue(
      new RegistrationError("UNAVAILABLE"),
    );

    const response = await POST(request({
      email: "trainer@example.com",
      password: "winter-lantern-copper-7391",
    }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "REGISTRATION_UNAVAILABLE",
    });

    expect(response.headers.get("cache-control"))
      .toBe("no-store");

    expect(send).not.toHaveBeenCalled();
  });

  it("enforces the rate limit before weak password checking", async () => {
    rate.mockResolvedValue(false);

    const response = await POST(request({
      email: "trainer@example.com",
      password: "123456789012345",
    }));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after"))
      .toBe("60");

    expect(begin).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("fails closed on SMTP error, without returning credentials", async () => {
    begin.mockResolvedValue({email:"trainer@example.com",token:"X".repeat(43)});
    send.mockRejectedValue(new Error("SMTP_SECRET_PLAINTEXT"));
    const response=await POST(request({email:"trainer@example.com",password:"winter-lantern-copper-7391"}));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("SMTP_SECRET");
  });
});
