import { describe, expect, it, vi } from "vitest";

import { createPasswordResetRequestHandler } from "./handler";

function request(email: string, origin = "https://trainer-crm.ru") {
  return new Request("https://trainer-crm.ru/api/auth/request-password-reset", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email }),
  });
}

describe("password reset email request", () => {
  it("acknowledges existing and unknown accounts before doing any account-specific work", async () => {
    const queue: Array<() => Promise<void>> = [];
    const token = "A".repeat(43);
    const begin = vi.fn(async (email: string) => email === "known@example.test" ? token : null);
    const send = vi.fn(async () => {});
    const markDelivered = vi.fn(async () => {});
    const handler = createPasswordResetRequestHandler(
      (work) => { queue.push(work); }, async () => true, begin, send, markDelivered,
    );

    const known = await handler(request(" Known@example.test "));
    const unknown = await handler(request("unknown@example.test"));

    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(await known.text()).toBe(await unknown.text());
    expect(known.headers.get("Cache-Control")).toBe("no-store");
    expect(begin).not.toHaveBeenCalled();
    await Promise.all(queue.map((work) => work()));
    expect(send).toHaveBeenCalledExactlyOnceWith("known@example.test", token);
    expect(markDelivered).toHaveBeenCalledExactlyOnceWith(token);
    expect(send.mock.invocationCallOrder[0]).toBeLessThan(markDelivered.mock.invocationCallOrder[0]);
  });

  it("rejects foreign origins and acknowledges throttled requests without scheduling mail", async () => {
    const after = vi.fn();
    const rate = vi.fn(async () => false);
    const handler = createPasswordResetRequestHandler(after, rate);

    expect((await handler(request("known@example.test", "https://other.invalid"))).status).toBe(400);
    expect(rate).not.toHaveBeenCalled();
    expect((await handler(request("known@example.test"))).status).toBe(202);
    expect(rate).toHaveBeenCalledOnce();
    expect(after).not.toHaveBeenCalled();
  });
});
