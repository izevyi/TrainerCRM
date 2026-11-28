BEGIN;

CREATE FUNCTION authn.create_trainer_session_with_rehash(
  p_trainer_subject_id uuid,
  p_verified_password_changed_at timestamptz,
  p_expected_hash text,
  p_new_hash text,
  p_token_sha256_digest bytea
)
RETURNS TABLE (
  session_id uuid,
  trainer_subject_id uuid,
  email_identity_id uuid,
  tenant_id uuid,
  created_at timestamptz,
  idle_expires_at timestamptz,
  absolute_expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, authn, pg_temp
AS $function$
BEGIN
  IF p_trainer_subject_id IS NULL OR
     p_verified_password_changed_at IS NULL OR
     p_expected_hash IS NULL OR
     p_new_hash IS NULL OR
     p_token_sha256_digest IS NULL OR
     octet_length(p_token_sha256_digest) <> 32 OR
     p_expected_hash !~ $regex$^\$scrypt\$v=1\$N=16384,r=8,p=1\$[A-Za-z0-9_-]{22,43}\$[A-Za-z0-9_-]{43}$$regex$ OR
     p_new_hash !~ $regex$^\$scrypt\$v=1\$N=131072,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$$regex$
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'TRAINER_REHASH_INPUT_INVALID';
  END IF;

  UPDATE authn.trainer_password_credentials AS credential
     SET password_hash = p_new_hash,
         updated_at = greatest(
           credential.updated_at,
           clock_timestamp()
         )
   WHERE credential.trainer_subject_id = p_trainer_subject_id
     AND credential.password_changed_at =
         p_verified_password_changed_at
     AND credential.password_hash = p_expected_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'TRAINER_REHASH_CONFLICT';
  END IF;

  RETURN QUERY
    SELECT *
    FROM authn.create_trainer_session(
      p_trainer_subject_id,
      p_verified_password_changed_at,
      p_token_sha256_digest
    );
END
$function$;

REVOKE ALL ON FUNCTION
  authn.create_trainer_session_with_rehash(
    uuid, timestamptz, text, text, bytea
  )
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  authn.create_trainer_session_with_rehash(
    uuid, timestamptz, text, text, bytea
  )
TO trainercrm_app;

COMMIT;
