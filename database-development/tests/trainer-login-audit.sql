-- Run against the disposable HTTP fixture after its two trainers have logged out.
BEGIN;

DO $test$
BEGIN
  IF (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'login.succeeded') <> 2
     OR (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'session.logged_out') <> 2
     OR (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'login.rate_limited') <> 1
     OR (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'login.rejected') < 18
  THEN RAISE EXCEPTION 'Unexpected audit counts after HTTP login and logout';
  END IF;

  IF EXISTS (
    SELECT 1 FROM booking.trainer_memberships AS membership
     WHERE (SELECT count(*) FROM authn.authentication_audit AS audit
             WHERE audit.actor_subject_id = membership.trainer_id AND audit.tenant_id = membership.tenant_id
               AND audit.event_type = 'login.succeeded' AND audit.result = 'succeeded') <> 1
        OR (SELECT count(*) FROM authn.authentication_audit AS audit
             WHERE audit.actor_subject_id = membership.trainer_id AND audit.tenant_id = membership.tenant_id
               AND audit.event_type = 'session.logged_out' AND audit.result = 'succeeded') <> 1
  ) THEN RAISE EXCEPTION 'Successful events must identify exactly the affected trainer and tenant';
  END IF;

  IF EXISTS (
    SELECT 1 FROM authn.authentication_audit
     WHERE event_type IN ('login.rejected', 'login.rate_limited')
       AND (tenant_id IS NOT NULL OR actor_subject_id IS NOT NULL OR target_subject_id IS NOT NULL
         OR relationship_client_id IS NOT NULL OR invitation_id IS NOT NULL OR result <> 'rejected'
         OR reason_code IS DISTINCT FROM
            CASE WHEN event_type = 'login.rejected' THEN 'INVALID_CREDENTIALS' ELSE 'RATE_LIMITED' END)
  ) THEN RAISE EXCEPTION 'Rejected logins must be unattributed and use fixed reasons';
  END IF;

  IF (SELECT count(*) <> count(DISTINCT correlation_id) FROM authn.authentication_audit
       WHERE event_type IN ('login.succeeded', 'login.rejected', 'login.rate_limited', 'session.logged_out'))
  THEN RAISE EXCEPTION 'Each event needs its own correlation ID';
  END IF;

  IF has_table_privilege('trainercrm_app','authn.authentication_audit','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_any_column_privilege('trainercrm_app','authn.authentication_audit','SELECT,INSERT,UPDATE')
     OR has_function_privilege('trainercrm_app','authn.record_trainer_login_rate_limit()', 'EXECUTE')
     OR NOT has_function_privilege('trainercrm_app','authn.record_rejected_trainer_login()', 'EXECUTE')
  THEN RAISE EXCEPTION 'Unexpected audit privileges for application role';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc AS fn
      CROSS JOIN LATERAL aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) AS acl
     WHERE fn.oid IN ('authn.record_rejected_trainer_login()'::regprocedure,
                      'authn.record_trainer_login_rate_limit()'::regprocedure,
                      'authn.audit_trainer_session_change()'::regprocedure)
       AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
  ) THEN RAISE EXCEPTION 'Public has access to a new audit function'; END IF;

  BEGIN
    INSERT INTO authn.authentication_audit (event_type, result, reason_code, correlation_id)
    VALUES ('login.rejected', 'rejected', 'OTHER_REASON', gen_random_uuid());
    RAISE EXCEPTION 'Unexpected reason accepted for a credential rejection';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  BEGIN
    DELETE FROM authn.authentication_audit WHERE event_type = 'login.succeeded';
    RAISE EXCEPTION 'Existing audit events could be deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'AUTHENTICATION_AUDIT_APPEND_ONLY' THEN RAISE; END IF;
  END;
END
$test$;

DO $test$
DECLARE
  ip_key bytea := sha256('audit-ip-fixture'::bytea);
  pair_key bytea;
  before_count integer;
  allowed boolean;
BEGIN
  SELECT count(*) INTO before_count FROM authn.authentication_audit WHERE event_type = 'login.rate_limited';
  FOR i IN 1..40 LOOP
    pair_key := sha256(convert_to('audit-pair-' || i::text,'UTF8'));
    allowed := authn.consume_trainer_login_attempt(ip_key, pair_key);
    IF allowed IS DISTINCT FROM (i <= 30) THEN RAISE EXCEPTION 'IP quota changed'; END IF;
  END LOOP;
  -- Continue with one pair behind an already blocked IP.
  FOR i IN 1..8 LOOP
    IF authn.consume_trainer_login_attempt(ip_key, pair_key) THEN
      RAISE EXCEPTION 'Blocked IP was allowed';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'login.rate_limited') <> before_count + 1
  THEN RAISE EXCEPTION 'Expected one event for the IP threshold in the window'; END IF;

  UPDATE authn.trainer_login_attempt_buckets SET window_started_at = clock_timestamp() - interval '61 seconds'
   WHERE key_digest IN (ip_key, pair_key);
  FOR i IN 1..7 LOOP
    allowed := authn.consume_trainer_login_attempt(ip_key, pair_key);
    IF allowed IS DISTINCT FROM (i <= 5) THEN RAISE EXCEPTION 'Pair quota failed to reset'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'login.rate_limited') <> before_count + 2
  THEN RAISE EXCEPTION 'Expected a new event on the next threshold crossing'; END IF;
END
$test$;

-- Introduce a test-only audit failure after creating a live session. Both the
-- rejected login transaction and the rejected logout transaction must roll back.
SELECT count(*) FROM (
  SELECT trainer_subject_id, password_changed_at FROM authn.trainer_password_credentials
  ORDER BY trainer_subject_id LIMIT 1
) AS trainer
CROSS JOIN LATERAL authn.create_trainer_session(
  trainer.trainer_subject_id, trainer.password_changed_at, sha256('audit-active-session'::bytea)
);

ALTER TABLE authn.authentication_audit ADD CONSTRAINT audit_fixture_write_failure
  CHECK (event_type NOT IN ('login.succeeded', 'session.logged_out')) NOT VALID;

DO $test$
DECLARE
  trainer authn.trainer_password_credentials%ROWTYPE;
  constraint_name_seen text;
BEGIN
  SELECT * INTO STRICT trainer FROM authn.trainer_password_credentials ORDER BY trainer_subject_id LIMIT 1;
  BEGIN
    PERFORM authn.create_trainer_session(trainer.trainer_subject_id, trainer.password_changed_at, sha256('audit-blocked-session'::bytea));
    RAISE EXCEPTION 'Login completed while its audit write failed';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
    IF constraint_name_seen <> 'audit_fixture_write_failure' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM authn.trainer_sessions WHERE token_sha256_digest = sha256('audit-blocked-session'::bytea))
  THEN RAISE EXCEPTION 'Failed login left an unaudited session'; END IF;

  BEGIN
    PERFORM authn.revoke_trainer_session(sha256('audit-active-session'::bytea));
    RAISE EXCEPTION 'Logout completed while its audit write failed';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
    IF constraint_name_seen <> 'audit_fixture_write_failure' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM authn.trainer_sessions
                  WHERE token_sha256_digest = sha256('audit-active-session'::bytea) AND revoked_at IS NULL)
  THEN RAISE EXCEPTION 'Logout and its audit row were not atomic'; END IF;
END
$test$;

ROLLBACK;
\echo PASS: login, credential rejection, bounded rate-limit events, idempotent logout, audit permissions and atomicity
