BEGIN;

-- Separate, least-privileged SECURITY DEFINER owner. Provision once by DBA:
-- CREATE ROLE trainercrm_registration_owner NOLOGIN NOSUPERUSER NOCREATEDB
--   NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
-- The migration operator must be a member of this owner role.
DO $preflight$
DECLARE r pg_catalog.pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO r FROM pg_catalog.pg_roles WHERE rolname='trainercrm_registration_owner';
  IF NOT FOUND OR r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR
     r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls OR
     EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid) THEN
    RAISE EXCEPTION 'trainercrm_registration_owner must be isolated NOLOGIN/NOINHERIT';
  END IF;
  IF NOT pg_catalog.pg_has_role(current_user, 'trainercrm_registration_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'migration operator lacks trainercrm_registration_owner membership';
  END IF;
END
$preflight$;

-- Local draft migration only. New versions require a later approved migration.
-- Preserve old pending rows but never verify them without documented consent.
CREATE TABLE authn.trainer_registration_legal (
  trainer_subject_id uuid PRIMARY KEY REFERENCES booking.auth_subjects(id) ON DELETE CASCADE,
  privacy_version text NOT NULL,
  agreement_version text NOT NULL,
  consent_version text NOT NULL,
  accepted_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  CHECK (accepted_at <= verified_at)
);
REVOKE ALL ON authn.trainer_registration_legal FROM PUBLIC, trainercrm_app;
GRANT CREATE ON SCHEMA authn TO trainercrm_registration_owner;
ALTER TABLE authn.trainer_registration_legal OWNER TO trainercrm_registration_owner;
SET LOCAL ROLE trainercrm_registration_owner;
ALTER TABLE authn.trainer_registration_pending
  ADD COLUMN privacy_version text,
  ADD COLUMN agreement_version text,
  ADD COLUMN consent_version text,
  ADD COLUMN accepted_at timestamptz,
  ADD CONSTRAINT pending_legal_all_or_none CHECK (
    (privacy_version IS NULL AND agreement_version IS NULL AND consent_version IS NULL AND accepted_at IS NULL)
    OR (privacy_version IS NOT NULL AND agreement_version IS NOT NULL AND consent_version IS NOT NULL AND accepted_at IS NOT NULL AND accepted_at=created_at)
  );
-- Remove old callable path entirely. No compatibility overload accepting no consent.
DROP FUNCTION authn.begin_trainer_registration(text,text,bytea);
CREATE FUNCTION authn.begin_trainer_registration(
  p_email text, p_password_hash text, p_token_digest bytea,
  p_privacy text, p_agreement text, p_consent text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,authn,booking
AS $function$
DECLARE v_id uuid;
BEGIN
  IF p_email IS NULL OR octet_length(p_email) NOT BETWEEN 3 AND 254 OR
     p_email <> lower(p_email) OR p_password_hash IS NULL OR
     p_password_hash NOT LIKE '$scrypt$%' OR
     octet_length(p_password_hash) NOT BETWEEN 30 AND 1024 OR
     p_token_digest IS NULL OR octet_length(p_token_digest)<>32 OR
     p_privacy IS DISTINCT FROM 'draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12' OR
     p_agreement IS DISTINCT FROM 'draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d' OR
     p_consent IS DISTINCT FROM 'draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='REGISTRATION_INPUT_INVALID';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('trainer-register:'||p_email,0));
  IF EXISTS (SELECT 1 FROM authn.email_identities WHERE canonical_email=p_email) THEN
    RETURN false;
  END IF;

  -- Clean up stale applications opportunistically, using an indexed predicate.
  DELETE FROM authn.trainer_registration_pending
   WHERE expires_at < transaction_timestamp() - interval '7 days';

  INSERT INTO authn.trainer_registration_pending AS pending
    (canonical_email,password_hash,token_digest,privacy_version,agreement_version,consent_version,accepted_at)
  VALUES (p_email,p_password_hash,p_token_digest,p_privacy,p_agreement,p_consent,transaction_timestamp())
  ON CONFLICT (canonical_email) DO UPDATE
    SET password_hash=EXCLUDED.password_hash,
        token_digest=EXCLUDED.token_digest,
        privacy_version=EXCLUDED.privacy_version,
        agreement_version=EXCLUDED.agreement_version,
        consent_version=EXCLUDED.consent_version,
        accepted_at=EXCLUDED.accepted_at,
        created_at=transaction_timestamp(),
        expires_at=transaction_timestamp()+interval '24 hours'
    WHERE pending.created_at <= transaction_timestamp() - interval '15 minutes'
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END
$function$;

-- A single atomic statement consumes the link and creates all required
-- subject/membership/verified-identity/credential rows. A replay returns none.
CREATE OR REPLACE FUNCTION authn.complete_trainer_registration(p_token_digest bytea)
RETURNS TABLE(trainer_id uuid, tenant_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,authn,booking
AS $function$
DECLARE
  v_pending authn.trainer_registration_pending%ROWTYPE;
  v_email text;
  v_trainer uuid := pg_catalog.gen_random_uuid();
  v_tenant uuid := pg_catalog.gen_random_uuid();
  v_identity uuid := pg_catalog.gen_random_uuid();
BEGIN
  IF p_token_digest IS NULL OR octet_length(p_token_digest)<>32 THEN
    RETURN;
  END IF;
  -- Read email first, take the SAME advisory lock as begin(), THEN lock the
  -- pending row. Avoid deadlock with concurrent ON CONFLICT updates.
  SELECT canonical_email INTO v_email FROM authn.trainer_registration_pending
   WHERE token_digest=p_token_digest;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('trainer-register:'||v_email,0));
  SELECT * INTO v_pending FROM authn.trainer_registration_pending
   WHERE token_digest=p_token_digest FOR UPDATE;
  IF NOT FOUND OR v_pending.expires_at <= transaction_timestamp() OR
     v_pending.accepted_at IS NULL OR
     v_pending.privacy_version IS DISTINCT FROM 'draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12' OR
     v_pending.agreement_version IS DISTINCT FROM 'draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d' OR
     v_pending.consent_version IS DISTINCT FROM 'draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813' THEN RETURN; END IF;
  DELETE FROM authn.trainer_registration_pending WHERE id=v_pending.id;
  IF EXISTS (SELECT 1 FROM authn.email_identities
             WHERE canonical_email=v_pending.canonical_email) THEN RETURN; END IF;

  INSERT INTO booking.tenants(id,public_slug)
    VALUES(v_tenant, 'trainer-'||replace(v_tenant::text,'-',''));
  INSERT INTO booking.auth_subjects(id,role,synthetic_phone_ref)
    VALUES(v_trainer,'trainer','synthetic:registration_'||replace(v_trainer::text,'-',''));
  INSERT INTO booking.trainer_memberships(tenant_id,trainer_id)
    VALUES(v_tenant,v_trainer);
  INSERT INTO authn.email_identities
    (id,subject_id,normalization_version,canonical_email,display_email,verified_at)
    VALUES(v_identity,v_trainer,1,v_pending.canonical_email,v_pending.canonical_email,transaction_timestamp());
  INSERT INTO authn.trainer_password_credentials
    (trainer_subject_id,email_identity_id,password_hash)
    VALUES(v_trainer,v_identity,v_pending.password_hash);
  INSERT INTO authn.trainer_registration_legal
    (trainer_subject_id, privacy_version, agreement_version, consent_version, accepted_at, verified_at)
  VALUES(v_trainer, v_pending.privacy_version, v_pending.agreement_version,
         v_pending.consent_version, v_pending.accepted_at, transaction_timestamp());
  RETURN QUERY SELECT v_trainer,v_tenant;
END
$function$;

REVOKE ALL ON FUNCTION authn.begin_trainer_registration(text,text,bytea,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION authn.complete_trainer_registration(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authn.begin_trainer_registration(text,text,bytea,text,text,text),
  authn.complete_trainer_registration(bytea) TO trainercrm_app;
RESET ROLE;
REVOKE CREATE ON SCHEMA authn FROM trainercrm_registration_owner;
COMMIT;
