-- Run after the disposable browser demo has seeded two verified trainers.
BEGIN;

DO $test$
DECLARE
  old_token bytea := sha256('old-password-reset-fixture'::bytea);
  failed_token bytea := sha256('failed-password-reset-fixture'::bytea);
  new_token bytea := sha256('new-password-reset-fixture'::bytea);
  expired_token bytea := sha256('expired-reset-fixture'::bytea);
  new_hash text := '$scrypt$v=1$N=131072,r=8,p=1$' || repeat('A',22) || '$' || repeat('A',43);
  legacy_hash text := replace(new_hash, 'N=131072', 'N=16384');
  session_one bytea := sha256('password-reset-session-one'::bytea);
  session_two bytea := sha256('password-reset-session-two'::bytea);
  one record;
  two record;
  audit_constraint text;
BEGIN
  SELECT * INTO STRICT one FROM authn.resolve_trainer_password('trainer.one@example.invalid');
  SELECT * INTO STRICT two FROM authn.resolve_trainer_password('trainer.two@example.invalid');

  IF authn.begin_trainer_password_reset('unknown@example.invalid', old_token)
     OR has_table_privilege('trainercrm_app', 'authn.trainer_password_resets', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_function_privilege('trainercrm_app', 'authn.trainer_password_reset_target(bytea)', 'EXECUTE')
  THEN RAISE EXCEPTION 'Reset lookup exposed an unknown account or internal data'; END IF;

  IF NOT authn.begin_trainer_password_reset('trainer.one@example.invalid', old_token) THEN
    RAISE EXCEPTION 'Initial reset request failed';
  END IF;
  PERFORM authn.mark_trainer_password_reset_delivered(old_token);
  IF authn.begin_trainer_password_reset('trainer.one@example.invalid', new_token)
     OR authn.trainer_password_reset_requires_strong_hash(old_token) IS NULL
     OR authn.trainer_password_reset_requires_strong_hash(new_token) IS NOT NULL
  THEN RAISE EXCEPTION 'Cooldown did not preserve the earlier link'; END IF;

  UPDATE authn.trainer_password_resets SET last_requested_at = clock_timestamp() - interval '3 minutes';
  IF NOT authn.begin_trainer_password_reset('trainer.one@example.invalid', failed_token)
     OR authn.trainer_password_reset_requires_strong_hash(old_token) IS NULL
  THEN RAISE EXCEPTION 'Unconfirmed delivery invalidated the previous link'; END IF;

  UPDATE authn.trainer_password_resets SET last_requested_at = clock_timestamp() - interval '3 minutes';
  IF NOT authn.begin_trainer_password_reset('trainer.one@example.invalid', new_token) THEN
    RAISE EXCEPTION 'Could not issue a replacement link past cooldown';
  END IF;
  PERFORM authn.mark_trainer_password_reset_delivered(failed_token);
  IF authn.trainer_password_reset_requires_strong_hash(old_token) IS NULL
     OR authn.trainer_password_reset_requires_strong_hash(failed_token) IS NOT NULL
  THEN RAISE EXCEPTION 'Late delivery callback changed the active link'; END IF;

  PERFORM authn.mark_trainer_password_reset_delivered(new_token);
  IF authn.trainer_password_reset_requires_strong_hash(old_token) IS NOT NULL THEN
    RAISE EXCEPTION 'Previous link survived replacement';
  END IF;

  IF NOT authn.begin_trainer_password_reset('trainer.two@example.invalid', expired_token) THEN
    RAISE EXCEPTION 'Could not generate an expiry fixture';
  END IF;
  UPDATE authn.trainer_password_resets
     SET last_requested_at = clock_timestamp() - interval '21 minutes' WHERE pending_digest = expired_token;
  PERFORM authn.mark_trainer_password_reset_delivered(expired_token);
  IF authn.trainer_password_reset_requires_strong_hash(expired_token) IS NOT NULL
     OR authn.complete_trainer_password_reset(expired_token, new_hash) IS NOT NULL
     OR EXISTS (SELECT 1 FROM authn.trainer_password_resets WHERE token_digest = expired_token)
  THEN RAISE EXCEPTION 'Expired reset link was accepted'; END IF;

  PERFORM authn.create_trainer_session(one.trainer_subject_id, one.password_changed_at, session_one);
  PERFORM authn.create_trainer_session(two.trainer_subject_id, two.password_changed_at, session_two);

  -- The auth HTTP setup has already upgraded trainer one's legacy credential.
  IF authn.trainer_password_reset_requires_strong_hash(new_token) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Reset did not identify the existing strong password hash';
  END IF;
  BEGIN
    PERFORM authn.complete_trainer_password_reset(new_token, legacy_hash);
    RAISE EXCEPTION 'Reset allowed a weaker hash';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PASSWORD_RESET_REQUIRES_STRONG_HASH' THEN RAISE; END IF;
  END;

  -- A refused audit write must roll back the password, link and sessions.
  ALTER TABLE authn.authentication_audit ADD CONSTRAINT reset_fixture_reject_completion
    CHECK (event_type <> 'password_reset.completed') NOT VALID;
  BEGIN
    PERFORM authn.complete_trainer_password_reset(new_token, new_hash);
    RAISE EXCEPTION 'Reset succeeded despite a rejected audit write';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS audit_constraint = CONSTRAINT_NAME;
    IF audit_constraint <> 'reset_fixture_reject_completion' THEN RAISE; END IF;
  END;
  ALTER TABLE authn.authentication_audit DROP CONSTRAINT reset_fixture_reject_completion;

  IF authn.trainer_password_reset_requires_strong_hash(new_token) IS NULL
     OR (SELECT password_hash FROM authn.trainer_password_credentials
          WHERE trainer_subject_id = one.trainer_subject_id) <> one.password_hash
     OR EXISTS (SELECT 1 FROM authn.trainer_sessions
                 WHERE token_sha256_digest = session_one AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Password reset is not atomic'; END IF;

  IF authn.complete_trainer_password_reset(new_token, new_hash) IS DISTINCT FROM 'trainer.one@example.invalid' THEN
    RAISE EXCEPTION 'Reset failed with its active link';
  END IF;
  IF authn.complete_trainer_password_reset(new_token, new_hash) IS NOT NULL
     OR authn.trainer_password_reset_requires_strong_hash(new_token) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM authn.trainer_password_credentials
                      WHERE trainer_subject_id = one.trainer_subject_id
                        AND password_changed_at > one.password_changed_at AND password_hash = new_hash)
     OR NOT EXISTS (SELECT 1 FROM authn.trainer_sessions
                      WHERE token_sha256_digest = session_one AND revoke_reason = 'password_reset')
     OR EXISTS (SELECT 1 FROM authn.trainer_sessions
                  WHERE token_sha256_digest = session_two AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Reset was not single use or session isolation failed'; END IF;

  IF (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'password_reset.requested'
        AND actor_subject_id = one.trainer_subject_id AND tenant_id = one.tenant_id) <> 3
     OR (SELECT count(*) FROM authn.authentication_audit WHERE event_type = 'password_reset.completed'
          AND actor_subject_id = one.trainer_subject_id AND tenant_id = one.tenant_id) <> 1
  THEN RAISE EXCEPTION 'Unexpected reset audit events'; END IF;
END
$test$;

ROLLBACK;
\echo PASS: password reset delivery, hash strength, expiry, audit atomicity and isolated session revocation
