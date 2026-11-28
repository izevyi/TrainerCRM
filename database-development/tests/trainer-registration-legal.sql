\set ON_ERROR_STOP on
SET ROLE trainercrm_app;
DO $test$
DECLARE
 h text := '$scrypt$v=1$N=16384,r=8,p=1$abcdefghijklmnopqrstuv$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN';
 d bytea := decode(repeat('b',64),'hex');
BEGIN
 IF to_regprocedure('authn.begin_trainer_registration(text,text,bytea)') IS NOT NULL THEN
   RAISE EXCEPTION 'legacy begin function remains'; END IF;
 IF EXISTS (SELECT 1 FROM authn.complete_trainer_registration(decode(repeat('a',64),'hex'))) THEN
   RAISE EXCEPTION 'legacy application verified'; END IF;
 BEGIN
   PERFORM authn.begin_trainer_registration('new@example.test',h,d,NULL,'obsolete','obsolete');
   RAISE EXCEPTION 'invalid versions accepted';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 IF NOT authn.begin_trainer_registration('new@example.test',h,d,'draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12','draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d','draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813') THEN
   RAISE EXCEPTION 'valid registration rejected'; END IF;
 IF authn.begin_trainer_registration('new@example.test',h,decode(repeat('c',64),'hex'),'draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12','draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d','draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813') THEN
   RAISE EXCEPTION 'cooldown bypassed'; END IF;
 IF NOT EXISTS (SELECT 1 FROM authn.complete_trainer_registration(d)) THEN
   RAISE EXCEPTION 'valid verification failed'; END IF;
 IF EXISTS (SELECT 1 FROM authn.complete_trainer_registration(d)) THEN
   RAISE EXCEPTION 'replay accepted'; END IF;
END
$test$;
RESET ROLE;
DO $audit$
BEGIN
 IF (SELECT count(*) FROM authn.trainer_registration_legal) <> 1 OR NOT EXISTS (
   SELECT 1 FROM authn.trainer_registration_legal l
     JOIN authn.email_identities e ON e.subject_id=l.trainer_subject_id
    WHERE e.canonical_email='new@example.test' AND l.privacy_version='draft-8a3f679eb2602626334e1d666a0377be146e0e288f99b691ee00e5442cbd5a12'
      AND l.agreement_version='draft-74cbe03947a89f29f5f784a5d0f539d99eb6c87459a87def787e94e1e44e281d' AND l.consent_version='draft-724ef4b32c0cc9917ddeff11396a2f22126cf2c66fab477571126332cacdc813'
      AND l.accepted_at <= l.verified_at
 ) THEN RAISE EXCEPTION 'legal record missing or incorrect'; END IF;
 IF EXISTS (SELECT 1 FROM authn.email_identities WHERE canonical_email='legacy@example.test') THEN
   RAISE EXCEPTION 'legacy identity created'; END IF;
 IF has_table_privilege('trainercrm_app','authn.trainer_registration_legal','SELECT,INSERT,UPDATE,DELETE') OR
    has_table_privilege('trainercrm_app','authn.trainer_registration_pending','SELECT,INSERT,UPDATE,DELETE') OR
    has_schema_privilege('trainercrm_registration_owner','authn','CREATE') THEN
   RAISE EXCEPTION 'unexpected grants'; END IF;
 RAISE NOTICE 'PASS: consent versions, atomic registration, replay, legacy rejection, restricted grants';
END
$audit$;
