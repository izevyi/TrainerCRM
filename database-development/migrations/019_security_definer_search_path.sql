BEGIN;

SET LOCAL search_path = pg_catalog, pg_temp;

-- Preserve function bodies, signatures, owners and grants.
-- Explicitly place the temporary schema last.

-- Functions owned by the migration operator.

ALTER FUNCTION authn.accept_new_email_invitation(uuid,uuid,uuid,uuid,smallint,bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.consume_preauth_nonce_and_accept_new_email_invitation(bytea,timestamptz,timestamptz,uuid,uuid,uuid,uuid,smallint,bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.create_trainer_session(uuid,timestamptz,bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.enforce_email_identity_immutability()
  SET search_path = pg_catalog, authn, pg_temp;

ALTER FUNCTION authn.enforce_relationship_transition()
  SET search_path = pg_catalog, authn, pg_temp;

ALTER FUNCTION authn.issue_email_invitation(uuid,uuid,uuid,uuid,text,smallint,bytea,smallint,text,text)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.reject_audit_mutation()
  SET search_path = pg_catalog, authn, pg_temp;

ALTER FUNCTION authn.resolve_trainer_password(text)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.resolve_trainer_session(bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.revoke_email_invitation(uuid,uuid,uuid,uuid,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.revoke_trainer_session(bytea)
  SET search_path = pg_catalog, authn, pg_temp;

ALTER FUNCTION authn.validate_email_identity_subject()
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.validate_invitation_transition()
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.validate_relationship_access()
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION authn.validate_trainer_password_credential()
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.book_slot(uuid,uuid,uuid,text,text)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.cancel_booking(uuid,uuid)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.cancel_booking_at(uuid,uuid,timestamptz)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.cancel_slot(uuid,uuid,bigint,boolean,text)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.set_authoritative_booking_period()
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.validate_client_identity_role()
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.validate_trainer_membership_role()
  SET search_path = pg_catalog, booking, pg_temp;

-- Client, appointment, workout and weight functions.

SET LOCAL ROLE trainercrm_clients_function_owner;

ALTER FUNCTION booking.cancel_trainer_appointment(bytea,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.create_trainer_appointment(bytea,uuid,timestamptz,timestamptz)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.create_trainer_client(bytea,text,numeric)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.create_trainer_workout(bytea,uuid,uuid,date,time,text,boolean,numeric,jsonb)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.delete_trainer_weight_measurement(bytea,uuid,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.get_trainer_workout(bytea,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.list_trainer_appointments(bytea,timestamptz,timestamptz)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.list_trainer_clients(bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.list_trainer_weight_measurements(bytea,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.list_trainer_workouts(bytea,uuid)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.reschedule_trainer_appointment(bytea,uuid,timestamptz,timestamptz)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.resolve_appointment_trainer(bytea)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.update_trainer_workout(bytea,uuid,uuid,uuid,date,time,text,boolean,numeric,jsonb)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.workout_document(uuid)
  SET search_path = pg_catalog, booking, pg_temp;

ALTER FUNCTION booking.write_trainer_weight_measurement(bytea,uuid,uuid,date,numeric)
  SET search_path = pg_catalog, booking, authn, pg_temp;

ALTER FUNCTION booking.write_trainer_workout(bytea,uuid,uuid,uuid,date,time,text,boolean,numeric,jsonb)
  SET search_path = pg_catalog, booking, authn, pg_temp;

RESET ROLE;

-- Login rate limiter.

SET LOCAL ROLE trainercrm_login_rate_owner;

ALTER FUNCTION authn.consume_trainer_login_attempt(bytea,bytea)
  SET search_path = pg_catalog, authn, pg_temp;

RESET ROLE;

-- Registration functions, following migration 018.

SET LOCAL ROLE trainercrm_registration_owner;

ALTER FUNCTION authn.begin_trainer_registration(text,text,bytea,text,text,text)
  SET search_path = pg_catalog, authn, booking, pg_temp;

ALTER FUNCTION authn.complete_trainer_registration(bytea)
  SET search_path = pg_catalog, authn, booking, pg_temp;

ALTER FUNCTION authn.consume_trainer_registration_attempt(bytea,bytea,bytea)
  SET search_path = pg_catalog, authn, pg_temp;

RESET ROLE;

-- Fail closed if any SECURITY DEFINER function was missed.

DO $check$
BEGIN
  IF (
    SELECT count(*)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('booking', 'authn')
      AND p.prosecdef
  ) <> 42 THEN
    RAISE EXCEPTION 'Unexpected SECURITY DEFINER function count';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('booking', 'authn')
      AND p.prosecdef
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(p.proconfig) AS s(setting)
        WHERE s.setting IN (
          'search_path=pg_catalog, booking, authn, pg_temp',
          'search_path=pg_catalog, authn, booking, pg_temp',
          'search_path=pg_catalog, booking, pg_temp',
          'search_path=pg_catalog, authn, pg_temp'
        )
      )
  ) THEN
    RAISE EXCEPTION 'Unsafe SECURITY DEFINER search_path';
  END IF;

  RAISE NOTICE 'PASS: all 42 SECURITY DEFINER functions hardened';
END
$check$;

COMMIT;
