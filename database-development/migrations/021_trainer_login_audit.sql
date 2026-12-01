BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;

ALTER TABLE authn.authentication_audit
  DROP CONSTRAINT authentication_audit_event_type_check,
  ADD CONSTRAINT authentication_audit_event_type_check CHECK (
    event_type IN (
      'identity.verified', 'invitation.created', 'invitation.accepted',
      'invitation.revoked', 'invitation.superseded', 'invitation.expired',
      'relationship.activated', 'relationship.revoked',
      'login.succeeded', 'login.rejected', 'login.rate_limited', 'session.logged_out'
    )
  ),
  ADD CONSTRAINT authentication_audit_login_fields_check CHECK (
    event_type NOT IN ('login.succeeded', 'login.rejected', 'login.rate_limited', 'session.logged_out')
    OR (
      relationship_client_id IS NULL AND invitation_id IS NULL AND target_subject_id IS NULL AND
      CASE WHEN event_type IN ('login.succeeded', 'session.logged_out')
        THEN result = 'succeeded' AND actor_subject_id IS NOT NULL
        ELSE result = 'rejected' AND tenant_id IS NULL AND actor_subject_id IS NULL
             AND reason_code = CASE WHEN event_type = 'login.rejected'
                                    THEN 'INVALID_CREDENTIALS' ELSE 'RATE_LIMITED' END
      END
    )
  );

-- The server can record only a generic rejection. It cannot supply a tenant,
-- subject, reason, token or request data to either of these two entry points.
CREATE FUNCTION authn.record_rejected_trainer_login()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  INSERT INTO authn.authentication_audit (event_type, result, reason_code, correlation_id)
  VALUES ('login.rejected', 'rejected', 'INVALID_CREDENTIALS', gen_random_uuid());
$function$;

REVOKE ALL ON FUNCTION authn.record_rejected_trainer_login() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authn.record_rejected_trainer_login() TO trainercrm_app;

CREATE FUNCTION authn.record_trainer_login_rate_limit()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
  INSERT INTO authn.authentication_audit (event_type, result, reason_code, correlation_id)
  VALUES ('login.rate_limited', 'rejected', 'RATE_LIMITED', gen_random_uuid());
$function$;

REVOKE ALL ON FUNCTION authn.record_trainer_login_rate_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authn.record_trainer_login_rate_limit() TO trainercrm_login_rate_owner;

-- The session functions (including rehash) create or revoke the session in
-- the same transaction as these triggers. A retry that changes no row emits nothing.
CREATE FUNCTION authn.audit_trainer_session_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  INSERT INTO authn.authentication_audit (
    event_type, result, tenant_id, actor_subject_id, correlation_id
  ) VALUES (
    CASE WHEN TG_OP = 'INSERT' THEN 'login.succeeded' ELSE 'session.logged_out' END,
    'succeeded',
    (SELECT membership.tenant_id FROM booking.trainer_memberships AS membership
      WHERE membership.trainer_id = NEW.trainer_subject_id),
    NEW.trainer_subject_id, gen_random_uuid()
  );
  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION authn.audit_trainer_session_change() FROM PUBLIC;

CREATE TRIGGER trainer_sessions_audit_login
AFTER INSERT ON authn.trainer_sessions
FOR EACH ROW WHEN (NEW.revoked_at IS NULL)
EXECUTE FUNCTION authn.audit_trainer_session_change();

CREATE TRIGGER trainer_sessions_audit_logout
AFTER UPDATE OF revoked_at ON authn.trainer_sessions
FOR EACH ROW WHEN (
  OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.revoke_reason = 'logout'
)
EXECUTE FUNCTION authn.audit_trainer_session_change();

-- Keep the owner, existing grants, rolling windows and lock order from 014.
CREATE OR REPLACE FUNCTION authn.consume_trainer_login_attempt(
  p_ip_digest bytea,
  p_pair_digest bytea
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, authn, pg_temp
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_ip_count integer;
  v_pair_count integer;
BEGIN
  IF p_ip_digest IS NULL OR p_pair_digest IS NULL OR
     octet_length(p_ip_digest) <> 32 OR
     octet_length(p_pair_digest) <> 32 OR
     p_ip_digest = p_pair_digest THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'LOGIN_RATE_INPUT_INVALID';
  END IF;

  -- Opportunistic cleanup, serialized across concurrent logins.
  IF random() < 0.02 AND pg_try_advisory_xact_lock(128394, 14) THEN
    DELETE FROM authn.trainer_login_attempt_buckets
      WHERE window_started_at < v_now - interval '2 minutes';
  END IF;

  INSERT INTO authn.trainer_login_attempt_buckets AS bucket
    (key_digest, window_started_at, attempt_count)
  VALUES (p_ip_digest, v_now, 1)
  ON CONFLICT (key_digest) DO UPDATE
    SET attempt_count = CASE
          WHEN bucket.window_started_at <= v_now - interval '60 seconds' THEN 1
          ELSE bucket.attempt_count + 1
        END,
        window_started_at = CASE
          WHEN bucket.window_started_at <= v_now - interval '60 seconds' THEN v_now
          ELSE bucket.window_started_at
        END
  RETURNING attempt_count INTO v_ip_count;

  INSERT INTO authn.trainer_login_attempt_buckets AS bucket
    (key_digest, window_started_at, attempt_count)
  VALUES (p_pair_digest, v_now, 1)
  ON CONFLICT (key_digest) DO UPDATE
    SET attempt_count = CASE
          WHEN bucket.window_started_at <= v_now - interval '60 seconds' THEN 1
          ELSE bucket.attempt_count + 1
        END,
        window_started_at = CASE
          WHEN bucket.window_started_at <= v_now - interval '60 seconds' THEN v_now
          ELSE bucket.window_started_at
        END
  RETURNING attempt_count INTO v_pair_count;

  -- Report the threshold crossing once. Once the IP is blocked, further
  -- pairs for that IP must not create an audit row on every request.
  IF v_ip_count = 31 OR (v_ip_count <= 30 AND v_pair_count = 6) THEN
    PERFORM authn.record_trainer_login_rate_limit();
  END IF;
  RETURN v_ip_count <= 30 AND v_pair_count <= 5;
END
$function$;

COMMIT;
