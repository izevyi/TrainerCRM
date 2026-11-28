\set ON_ERROR_STOP on

UPDATE authn.trainer_password_credentials
SET password_hash =
  '$scrypt$v=1$N=16384,r=8,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

SET ROLE trainercrm_app;

DO $tests$
DECLARE
  first_trainer record;
  second_trainer record;
  resolved record;

  strong_hash text :=
    '$scrypt$v=1$N=131072,r=8,p=1$AAECAwQFBgcICQoLDA0ODw$8lwah1tlKW3WvebaeL7iGP_iQYf0FKUz96nvBvV2Oyk';

  new_digest bytea := decode(repeat('55',32),'hex');
  n integer;
BEGIN

  SELECT * INTO STRICT first_trainer
  FROM authn.resolve_trainer_password('one@example.invalid');

  SELECT * INTO STRICT second_trainer
  FROM authn.resolve_trainer_password('two@example.invalid');

  SELECT count(*) INTO n
  FROM authn.create_trainer_session_with_rehash(
    first_trainer.trainer_subject_id,
    first_trainer.password_changed_at,
    first_trainer.password_hash,
    strong_hash,
    new_digest
  );

  IF n <> 1 THEN
    RAISE EXCEPTION 'New session was not created';
  END IF;

  SELECT * INTO STRICT resolved
  FROM authn.resolve_trainer_password('one@example.invalid');

  IF resolved.password_hash IS DISTINCT FROM strong_hash OR
     resolved.password_changed_at IS DISTINCT FROM
       first_trainer.password_changed_at
  THEN
    RAISE EXCEPTION 'Hash or password timestamp mismatch';
  END IF;

  RAISE NOTICE 'PASS: strong hash stored, password timestamp preserved';

  SELECT count(*) INTO n
  FROM authn.resolve_trainer_session(
    decode(repeat('11',32),'hex')
  );

  IF n <> 1 THEN
    RAISE EXCEPTION 'Existing session was invalidated';
  END IF;

  SELECT count(*) INTO n
  FROM authn.resolve_trainer_session(new_digest);

  IF n <> 1 THEN
    RAISE EXCEPTION 'New session is invalid';
  END IF;

  RAISE NOTICE 'PASS: old and new sessions remain valid';

  BEGIN
    PERFORM authn.create_trainer_session_with_rehash(
      first_trainer.trainer_subject_id,
      first_trainer.password_changed_at,
      first_trainer.password_hash,
      strong_hash,
      decode(repeat('66',32),'hex')
    );

    RAISE EXCEPTION 'Stale hash accepted';

  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'TRAINER_REHASH_CONFLICT' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS: stale hash rejected';

  BEGIN
    PERFORM authn.create_trainer_session_with_rehash(
      second_trainer.trainer_subject_id,
      second_trainer.password_changed_at - interval '1 microsecond',
      second_trainer.password_hash,
      strong_hash,
      decode(repeat('77',32),'hex')
    );

    RAISE EXCEPTION 'Stale timestamp accepted';

  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'TRAINER_REHASH_CONFLICT' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS: stale password timestamp rejected';

  BEGIN
    PERFORM authn.create_trainer_session_with_rehash(
      second_trainer.trainer_subject_id,
      second_trainer.password_changed_at,
      second_trainer.password_hash,
      second_trainer.password_hash,
      decode(repeat('88',32),'hex')
    );

    RAISE EXCEPTION 'Weak replacement accepted';

  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM <> 'TRAINER_REHASH_INPUT_INVALID' THEN
      RAISE;
    END IF;
  END;

  RAISE NOTICE 'PASS: weak replacement rejected';

  BEGIN
    PERFORM authn.create_trainer_session_with_rehash(
      second_trainer.trainer_subject_id,
      second_trainer.password_changed_at,
      second_trainer.password_hash,
      strong_hash,
      decode(repeat('11',32),'hex')
    );

    RAISE EXCEPTION 'Duplicate session token accepted';

  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'SESSION_INPUT_INVALID' THEN
      RAISE;
    END IF;
  END;

  SELECT * INTO STRICT resolved
  FROM authn.resolve_trainer_password('two@example.invalid');

  IF resolved.password_hash IS DISTINCT FROM
       second_trainer.password_hash OR
     resolved.password_changed_at IS DISTINCT FROM
       second_trainer.password_changed_at
  THEN
    RAISE EXCEPTION 'Failed session creation changed password';
  END IF;

  RAISE NOTICE 'PASS: failed session creation rolled back hash update';

END
$tests$;

RESET ROLE;

DO $security$
BEGIN
  IF has_table_privilege(
    'trainercrm_app',
    'authn.trainer_password_credentials',
    'SELECT,INSERT,UPDATE,DELETE'
  ) OR has_any_column_privilege(
    'trainercrm_app',
    'authn.trainer_password_credentials',
    'SELECT,INSERT,UPDATE'
  ) THEN
    RAISE EXCEPTION 'Unsafe direct credential privileges';
  END IF;

  IF has_function_privilege(
    'public',
    'authn.create_trainer_session_with_rehash(uuid,timestamptz,text,text,bytea)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Unsafe PUBLIC EXECUTE';
  END IF;

  RAISE NOTICE 'PASS: credential permissions remain restricted';
END
$security$;

SELECT 'PASS: password rehash integration tests';
