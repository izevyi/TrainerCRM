import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { LEGAL_DRAFT_TEXTS } from "./legal-draft-texts";
import { LEGAL_VERSIONS, validRegistrationLegal } from "./legal-versions";

describe("registration legal versions", () => {
  it("matches each exact document text", () => {
    for (const key of Object.keys(LEGAL_VERSIONS) as Array<keyof typeof LEGAL_VERSIONS>) {
      expect(LEGAL_VERSIONS[key]).toBe("draft-" + createHash("sha256").update(LEGAL_DRAFT_TEXTS[key]).digest("hex"));
    }
  });
  it("requires explicit independent acknowledgements", () => {
    expect(validRegistrationLegal({...LEGAL_VERSIONS, agreementAccepted:true, consentAccepted:true})).toBe(true);
    expect(validRegistrationLegal({...LEGAL_VERSIONS, agreementAccepted:true, consentAccepted:false})).toBe(false);
  });
});
