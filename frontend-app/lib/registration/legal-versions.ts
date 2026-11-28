// Draft versions are content hashes. Do not deploy until the documents are approved.
export const LEGAL_VERSIONS = {
  "privacy": "draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12",
  "agreement": "draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d",
  "consent": "draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813"
} as const;

export type RegistrationLegal = { privacy: string; agreement: string; consent: string; agreementAccepted: true; consentAccepted: true };

export function validRegistrationLegal(value: unknown): value is RegistrationLegal {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return Object.keys(v).length === 5 && v.privacy === LEGAL_VERSIONS.privacy &&
    v.agreement === LEGAL_VERSIONS.agreement && v.consent === LEGAL_VERSIONS.consent &&
    v.agreementAccepted === true && v.consentAccepted === true;
}
