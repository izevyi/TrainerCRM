BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;

ALTER TABLE authn.authentication_audit
  DROP CONSTRAINT authentication_audit_event_type_check,
  ADD CONSTRAINT authentication_audit_event_type_check CHECK (
    event_type IN (
      'identity.verified', 'invitation.created', 'invitation.accepted',
      'invitation.revoked', 'invitation.superseded', 'invitation.expired',
      'relationship.activated', 'relationship.revoked',
      'login.succeeded', 'login.rejected', 'login.rate_limited', 'session.logged_out',
      'password_reset.requested', 'password_reset.completed'
    )
  ),
  ADD CONSTRAINT authentication_audit_password_reset_fields_check CHECK (
    event_type NOT IN ('password_reset.requested', 'password_reset.completed')
    OR (
      result = 'succeeded' AND tenant_id IS NOT NULL AND actor_subject_id IS NOT NULL
      AND relationship_client_id IS NULL AND invitation_id IS NULL AND target_subject_id IS NULL
    )
  );

CREATE TABLE authn.trainer_password_resets (
  trainer_subject_id uuid PRIMARY KEY
    REFERENCES authn.trainer_password_credentials(trainer_subject_id) ON DELETE CASCADE,
  email_identity_id uuid NOT NULL,
  password_changed_at timestamptz NOT NULL,
  token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
  issued_at timestamptz NOT NULL
);
REVOKE ALL ON authn.trainer_password_resets FROM PUBLIC, trainercrm_app;

CREATE FUNCTION authn.begin_trainer_password_reset(p_email text, p_digest bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_trainer uuid;
  v_email_identity uuid;
  v_tenant uuid;
  v_changed timestamptz;
  v_now timestamptz;
BEGIN
  IF p_digest IS NULL OR octet_length(p_digest) <> 32 THEN
    RETURN false;
  END IF;

  -- Use the same eligibility rules as password login. Serialize changes for
  -- this trainer by locking the credential before touching a reset or session.
  SELECT login.trainer_subject_id, login.email_identity_id, login.tenant_id,
         login.password_changed_at
    INTO v_trainer, v_email_identity, v_tenant, v_changed
    FROM authn.resolve_trainer_password(p_email) AS login
    JOIN authn.trainer_password_credentials AS credential
      ON credential.trainer_subject_id = login.trainer_subject_id
     AND credential.email_identity_id = login.email_identity_id
     AND credential.password_changed_at = login.password_changed_at
   FOR UPDATE OF credential;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_now := clock_timestamp();
  INSERT INTO authn.trainer_password_resets AS reset
    (trainer_subject_id, email_identity_id, password_changed_at, token_digest, issued_at)
  VALUES (v_trainer, v_email_identity, v_changed, p_digest, v_now)
  ON CONFLICT (trainer_subject_id) DO UPDATE
    SET email_identity_id = EXCLUDED.email_identity_id,
        password_changed_at = EXCLUDED.password_changed_at,
        token_digest = EXCLUDED.token_digest,
        issued_at = EXCLUDED.issued_at
  WHERE reset.issued_at <= v_now - interval '2 minutes';

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO authn.authentication_audit
    (event_type, result, tenant_id, actor_subject_id, correlation_id)
  VALUES ('password_reset.requested', 'succeeded', v_tenant, v_trainer, gen_random_uuid());
  RETURN true;
END
$function$;

-- Internal lookup. The address is used only for the completion notification.
CREATE FUNCTION authn.trainer_password_reset_target(p_digest bytea)
RETURNS TABLE (trainer_subject_id uuid, tenant_id uuid, canonical_email text)
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT reset.trainer_subject_id, login.tenant_id, identity.canonical_email
    FROM authn.trainer_password_resets AS reset
    JOIN authn.email_identities AS identity ON identity.id = reset.email_identity_id
    JOIN LATERAL authn.resolve_trainer_password(identity.canonical_email) AS login
      ON login.trainer_subject_id = reset.trainer_subject_id
     AND login.email_identity_id = reset.email_identity_id
     AND login.password_changed_at = reset.password_changed_at
   WHERE reset.token_digest = p_digest
     AND reset.issued_at > clock_timestamp() - interval '20 minutes'
$function$;
REVOKE ALL ON FUNCTION authn.trainer_password_reset_target(bytea) FROM PUBLIC, trainercrm_app;

CREATE FUNCTION authn.trainer_password_reset_is_usable(p_digest bytea)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM authn.trainer_password_reset_target(p_digest))
$function$;

CREATE FUNCTION authn.complete_trainer_password_reset(p_digest bytea, p_hash text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_trainer uuid;
  v_tenant uuid;
  v_now timestamptz;
  v_email text;
BEGIN
  IF p_digest IS NULL OR octet_length(p_digest) <> 32 OR p_hash IS NULL OR
     p_hash !~ $regex$^\$scrypt\$v=1\$N=(16384|131072),r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$$regex$
  THEN
    RETURN NULL;
  END IF;

  SELECT credential.trainer_subject_id INTO v_trainer
    FROM authn.trainer_password_resets AS reset
    JOIN authn.trainer_password_credentials AS credential USING (trainer_subject_id)
   WHERE reset.token_digest = p_digest
   FOR UPDATE OF credential;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Re-read eligibility and expiry after the credential lock. An earlier
  -- completion or replacement may have invalidated the token while we waited.
  SELECT target.tenant_id, target.canonical_email INTO v_tenant, v_email
    FROM authn.trainer_password_reset_target(p_digest) AS target
   WHERE target.trainer_subject_id = v_trainer;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_now := clock_timestamp();
  UPDATE authn.trainer_password_credentials
     SET password_hash = p_hash,
         password_changed_at = greatest(v_now, password_changed_at + interval '1 microsecond'),
         updated_at = greatest(v_now, updated_at, password_changed_at + interval '1 microsecond')
   WHERE trainer_subject_id = v_trainer;

  DELETE FROM authn.trainer_password_resets WHERE trainer_subject_id = v_trainer;

  UPDATE authn.trainer_sessions
     SET revoked_at = greatest(v_now, created_at), revoke_reason = 'password_reset'
   WHERE trainer_subject_id = v_trainer AND revoked_at IS NULL;

  INSERT INTO authn.authentication_audit
    (event_type, result, tenant_id, actor_subject_id, correlation_id)
  VALUES ('password_reset.completed', 'succeeded', v_tenant, v_trainer, gen_random_uuid());
  RETURN v_email;
END
$function$;

REVOKE ALL ON FUNCTION authn.begin_trainer_password_reset(text, bytea),
  authn.trainer_password_reset_is_usable(bytea),
  authn.complete_trainer_password_reset(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authn.begin_trainer_password_reset(text, bytea),
  authn.trainer_password_reset_is_usable(bytea),
  authn.complete_trainer_password_reset(bytea, text) TO trainercrm_app;

COMMIT;
