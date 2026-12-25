-- RFS17 / CA-S17 / AB25: Automated operational retention lifecycle; evidence remains append-only.
-- retiro_evidence_writer receives DELETE ONLY on disposable operational tables, NEVER on evidence_event.
GRANT DELETE ON public.identity_retiredrefresh, public.identity_invitation,
 public.notification_worker_endpoint TO retiro_evidence_writer;

CREATE FUNCTION public.e5_check_evidence_immutability() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH offenders AS (
  SELECT grantee, privilege_type
  FROM information_schema.role_table_grants
  WHERE table_schema='public'
    AND table_name IN ('evidence_event','evidence_receipt')
    AND privilege_type IN ('UPDATE','DELETE','TRUNCATE')
    AND grantee IN (
     'retiro_runtime','retiro_importer','retiro_archiver','retiro_notifier',
     'retiro_school_read','retiro_system_read','retiro_evidence_writer','PUBLIC'
    )
 )
 SELECT jsonb_build_object(
  'immutable', NOT EXISTS(SELECT 1 FROM offenders),
  'offending_grant_count', (SELECT count(*) FROM offenders)
 );
$$;

CREATE FUNCTION public.e5_apply_retention(
 correlation uuid, policy jsonb, dry_run boolean, operator text, approval text, reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  sess_days integer;
  push_days integer;
  photo_days integer;
  ev_days integer;
  key_days integer;
  stamp timestamptz := clock_timestamp();
  retired_count integer := 0;
  invitation_count integer := 0;
  endpoint_count integer := 0;
  photo_count integer := 0;
  eid uuid := NULL;
BEGIN
 IF operator IS NULL OR length(btrim(operator)) NOT BETWEEN 1 AND 160
  OR approval IS NULL OR length(btrim(approval)) NOT BETWEEN 1 AND 160
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500
  OR policy IS NULL OR dry_run IS NULL THEN
  RAISE EXCEPTION 'invalid retention input' USING ERRCODE='22023';
 END IF;
 IF (policy->>'manual_evidence_purge_allowed') IS DISTINCT FROM 'false'
  OR (policy->>'active_references_or_incident_hold_override_deletion') IS DISTINCT FROM 'true' THEN
  RAISE EXCEPTION 'retention policy violates RFS17 invariants' USING ERRCODE='22023';
 END IF;
 sess_days := (policy->>'expired_identity_sessions_and_invitation_hashes_days')::integer;
 push_days := (policy->>'inactive_push_endpoints_days')::integer;
 photo_days := (policy->>'caregiver_photos_days_after_last_authorization_ends')::integer;
 ev_days := (policy->>'evidence_and_signed_manifests_days')::integer;
 key_days := (policy->>'minimum_key_custody_days_after_last_protected_write')::integer;
 IF sess_days < 1 OR push_days < 1 OR photo_days < 1 OR ev_days < 7 OR key_days < ev_days + 7 THEN
  RAISE EXCEPTION 'retention thresholds violate custody rules' USING ERRCODE='22023';
 END IF;

 IF dry_run THEN
  SELECT count(*) INTO retired_count FROM public.identity_retiredrefresh rr
   JOIN public.identity_session s ON s.id=rr.session_id
   WHERE rr.retired_at < stamp - make_interval(days => sess_days)
     AND (s.revoked_at IS NOT NULL OR s.expires_at < stamp - make_interval(days => sess_days));

  SELECT count(*) INTO invitation_count FROM public.identity_invitation inv
   WHERE (inv.used_at IS NOT NULL OR inv.revoked_at IS NOT NULL OR inv.expires_at < stamp)
     AND greatest(inv.expires_at, coalesce(inv.used_at, inv.expires_at), coalesce(inv.revoked_at, inv.expires_at))
         < stamp - make_interval(days => sess_days);

  SELECT count(*) INTO endpoint_count FROM public.notification_worker_endpoint ep
   WHERE NOT ep.active
     AND ep.updated_at < stamp - make_interval(days => push_days)
     AND NOT EXISTS(SELECT 1 FROM public.notification_worker_attempt a WHERE a.endpoint_id=ep.id);

  SELECT count(*) INTO photo_count FROM public.authorization_caregiver cg
   WHERE octet_length(cg.photo) > 0
     AND NOT EXISTS(
      SELECT 1 FROM public.authorization_authorization au
      WHERE au.caregiver_id=cg.id
        AND (au.revoked_at IS NULL OR au.revoked_at >= stamp - make_interval(days => photo_days))
     )
     AND NOT EXISTS(
      SELECT 1 FROM public.pickup_operation op
      JOIN public.pickup_episode ep ON ep.id=op.episode_id
      WHERE ep.student_id=cg.student_id AND op.state IN ('PENDIENTE_ARCHIVO','HABILITADA','INCIDENCIA')
     );
 ELSE
  DELETE FROM public.identity_retiredrefresh rr
   USING public.identity_session s
   WHERE s.id=rr.session_id
     AND rr.retired_at < stamp - make_interval(days => sess_days)
     AND (s.revoked_at IS NOT NULL OR s.expires_at < stamp - make_interval(days => sess_days));
  GET DIAGNOSTICS retired_count = ROW_COUNT;

  DELETE FROM public.identity_invitation inv
   WHERE (inv.used_at IS NOT NULL OR inv.revoked_at IS NOT NULL OR inv.expires_at < stamp)
     AND greatest(inv.expires_at, coalesce(inv.used_at, inv.expires_at), coalesce(inv.revoked_at, inv.expires_at))
         < stamp - make_interval(days => sess_days);
  GET DIAGNOSTICS invitation_count = ROW_COUNT;

  DELETE FROM public.notification_worker_endpoint ep
   WHERE NOT ep.active
     AND ep.updated_at < stamp - make_interval(days => push_days)
     AND NOT EXISTS(SELECT 1 FROM public.notification_worker_attempt a WHERE a.endpoint_id=ep.id);
  GET DIAGNOSTICS endpoint_count = ROW_COUNT;

  UPDATE public.authorization_caregiver cg
   SET photo = E''::bytea, active = false
   WHERE octet_length(cg.photo) > 0
     AND NOT EXISTS(
      SELECT 1 FROM public.authorization_authorization au
      WHERE au.caregiver_id=cg.id
        AND (au.revoked_at IS NULL OR au.revoked_at >= stamp - make_interval(days => photo_days))
     )
     AND NOT EXISTS(
      SELECT 1 FROM public.pickup_operation op
      JOIN public.pickup_episode ep ON ep.id=op.episode_id
      WHERE ep.student_id=cg.student_id AND op.state IN ('PENDIENTE_ARCHIVO','HABILITADA','INCIDENCIA')
     );
  GET DIAGNOSTICS photo_count = ROW_COUNT;

  eid := public.e1_append('RETENTION_CYCLE_EXECUTED', NULL, NULL, correlation,
   jsonb_build_object(
    'retired_refreshes_purged', retired_count,
    'expired_invitations_purged', invitation_count,
    'inactive_endpoints_purged', endpoint_count,
    'expired_caregiver_photos_cleared', photo_count,
    'evidence_events_purged', 0,
    'operator', btrim(operator),
    'approval', btrim(approval),
    'reason', btrim(reason),
    'credential', session_user
   ));
 END IF;

 RETURN jsonb_build_object(
  'dry_run', dry_run,
  'retired_refreshes_purged', retired_count,
  'expired_invitations_purged', invitation_count,
  'inactive_endpoints_purged', endpoint_count,
  'expired_caregiver_photos_cleared', photo_count,
  'evidence_events_purged', 0,
  'event_id', eid
 );
END $$;

REVOKE ALL ON FUNCTION public.e5_check_evidence_immutability() FROM PUBLIC;
ALTER FUNCTION public.e5_check_evidence_immutability() OWNER TO retiro_evidence_writer;
GRANT EXECUTE ON FUNCTION public.e5_check_evidence_immutability() TO retiro_importer;

REVOKE ALL ON FUNCTION public.e5_apply_retention(uuid,jsonb,boolean,text,text,text) FROM PUBLIC;
ALTER FUNCTION public.e5_apply_retention(uuid,jsonb,boolean,text,text,text) OWNER TO retiro_evidence_writer;
GRANT EXECUTE ON FUNCTION public.e5_apply_retention(uuid,jsonb,boolean,text,text,text) TO retiro_importer;
