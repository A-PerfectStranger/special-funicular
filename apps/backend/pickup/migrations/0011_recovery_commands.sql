-- RFS24 / CA-S24 / AB17 / AT08: recovery epoch, door suspension and WORM reconciliation.
DO $$ DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['pickup_recoverystate','pickup_reconciledepisodeblock'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY recovery_writer ON public.%I TO retiro_evidence_writer USING(true) WITH CHECK(true)',tab);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON public.%I TO retiro_evidence_writer',tab);
 END LOOP;
END $$;

INSERT INTO public.pickup_recoverystate(id,epoch,door_suspended,suspended_reason,reconciled_sequence,reconciled_digest,updated_at)
VALUES(1,1,false,'',0,repeat('0',64),clock_timestamp()) ON CONFLICT DO NOTHING;

CREATE FUNCTION public.e5_current_epoch() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT epoch FROM public.pickup_recoverystate WHERE id=1;
$$;

CREATE FUNCTION public.e5_door_open() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT COALESCE((SELECT NOT door_suspended FROM public.pickup_recoverystate WHERE id=1),false);
$$;

CREATE OR REPLACE FUNCTION public.e1_current_account() RETURNS SETOF public.identity_account
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.* FROM public.identity_account a JOIN public.identity_session s ON s.account_id=a.id
  WHERE s.access_hash=current_setting('app.session_hash',true)
    AND s.epoch=public.e5_current_epoch()
    AND a.active AND a.version=s.account_version AND s.revoked_at IS NULL
    AND s.enabled_at IS NOT NULL AND s.expires_at>statement_timestamp()
    AND (s.channel='web' OR s.access_expires_at>statement_timestamp())
    AND s.last_seen_at > statement_timestamp() -
        CASE WHEN a.role='GUARDIA' THEN interval '5 minutes' ELSE interval '15 minutes' END
    AND (a.school_id IS NULL OR EXISTS
      (SELECT 1 FROM public.school_roster_school sch WHERE sch.id=a.school_id AND sch.active));
$$;

CREATE OR REPLACE FUNCTION public.e1_open_session(login_id uuid, issuer text, subject text,
  access_hash text, refresh_hash text, authenticated_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.identity_account; l public.identity_loginrequest; sid uuid := gen_random_uuid();
  stamp timestamptz := clock_timestamp(); eid uuid; deadline timestamptz; cur_epoch bigint;
BEGIN
  SELECT * INTO l FROM public.identity_loginrequest WHERE id=login_id AND consumed_at IS NOT NULL
    AND expires_at>stamp AND purpose='login';
  IF NOT FOUND THEN RAISE EXCEPTION 'login rejected' USING ERRCODE='28000'; END IF;
  SELECT * INTO a FROM public.identity_account WHERE identity_account.issuer=e1_open_session.issuer
    AND identity_account.subject=e1_open_session.subject AND active FOR SHARE;
  IF NOT FOUND OR (a.school_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM public.school_roster_school WHERE id=a.school_id AND active))
    OR (l.channel='web' AND a.role NOT IN ('ADMIN_ESCUELA','ADMIN_SISTEMA'))
    OR (l.channel='mobile' AND a.role NOT IN ('PADRE','GUARDIA'))
    OR authenticated_at>stamp+interval '30 seconds'
    OR authenticated_at<stamp-interval '5 minutes' THEN
    RAISE EXCEPTION 'login rejected' USING ERRCODE='28000';
  END IF;
  cur_epoch := public.e5_current_epoch();
  IF a.role='ADMIN_ESCUELA' THEN
    eid := public.e1_append('SCHOOL_LOGIN',a.id,a.school_id,login_id,
      jsonb_build_object('role',a.role,'result','PENDING_PROTECTION'));
    deadline := stamp+interval '5 seconds';
  ELSE
    PERFORM public.e1_append('SESSION_OPENED',a.id,a.school_id,login_id,
      jsonb_build_object('role',a.role,'result','VERIFIED'));
  END IF;
  INSERT INTO public.identity_session(id,account_id,account_version,login_id,channel,
    access_hash,refresh_hash,access_expires_at,expires_at,last_seen_at,authenticated_at,
    access_event_id,protection_deadline,enabled_at,epoch)
    VALUES(sid,a.id,a.version,login_id,l.channel,access_hash,refresh_hash,stamp+interval '5 minutes',
      stamp+CASE WHEN l.channel='web' THEN interval '12 hours' ELSE interval '7 days' END,
      stamp,authenticated_at,eid,deadline,CASE WHEN eid IS NULL THEN stamp END,cur_epoch);
  RETURN jsonb_build_object('session_id',sid,'account_id',a.id,'role',a.role,
    'school_id',a.school_id,'site_id',a.site_id,'event_id',eid,'deadline',deadline);
END $$;

CREATE OR REPLACE FUNCTION public.e1_refresh(old_refresh text, new_access text, new_refresh text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s public.identity_session; a public.identity_account; stamp timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO s FROM public.identity_session WHERE refresh_hash=old_refresh FOR UPDATE;
  IF NOT FOUND THEN
    SELECT session.* INTO s FROM public.identity_session session
      JOIN public.identity_retiredrefresh retired ON retired.session_id=session.id
      WHERE retired.token_hash=old_refresh FOR UPDATE OF session;
    IF FOUND AND s.revoked_at IS NULL THEN
      UPDATE public.identity_session SET revoked_at=stamp WHERE id=s.id;
      PERFORM public.e1_append('SESSION_REFRESH_REPLAY',s.account_id,
        (SELECT school_id FROM public.identity_account WHERE id=s.account_id),s.id,
        jsonb_build_object('result','REVOKED'));
    END IF;
    RETURN false;
  END IF;
  SELECT * INTO a FROM public.identity_account WHERE id=s.account_id FOR SHARE;
  IF s.channel<>'mobile' OR s.revoked_at IS NOT NULL OR NOT a.active OR
    s.epoch<>public.e5_current_epoch() OR
    a.version<>s.account_version OR s.expires_at<=stamp OR s.enabled_at IS NULL OR
    s.last_seen_at<=stamp-(CASE WHEN a.role='GUARDIA' THEN interval '5 minutes'
      ELSE interval '15 minutes' END)
    OR (a.school_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM public.school_roster_school WHERE id=a.school_id AND active)) THEN
    RETURN false;
  END IF;
  IF new_access !~ '^[0-9a-f]{64}$' OR new_refresh !~ '^[0-9a-f]{64}$'
    OR new_refresh=old_refresh THEN RETURN false; END IF;
  INSERT INTO public.identity_retiredrefresh(token_hash,session_id,retired_at)
    VALUES(old_refresh,s.id,stamp);
  UPDATE public.identity_session SET access_hash=new_access,refresh_hash=new_refresh,
    access_expires_at=stamp+interval '5 minutes',last_seen_at=stamp WHERE id=s.id;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.e3_versions(tid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM public.pickup_token t JOIN public.pickup_episode ep ON ep.id=t.episode_id
 JOIN public.authorization_authorization au ON au.id=t.authorization_id AND au.revoked_at IS NULL AND au.version=t.authorization_version
 JOIN public.authorization_caregiver c ON c.id=au.caregiver_id AND c.active AND c.version=au.caregiver_version
 JOIN public.authorization_policy p ON p.student_id=ep.student_id AND NOT p.blocked AND p.version=au.policy_version
 JOIN public.school_roster_student s ON s.id=ep.student_id AND s.active
 JOIN public.school_roster_school sch ON sch.id=s.school_id AND sch.active
 JOIN public.school_roster_link l ON l.student_id=s.id AND l.active AND l.principal AND l.version=au.link_version
 JOIN public.school_roster_parent pa ON pa.id=l.parent_id AND pa.account_id=au.created_by_id
 JOIN public.identity_account a ON a.id=pa.account_id AND a.active
 WHERE t.id=tid AND t.invalidated_at IS NULL
   AND t.epoch=public.e5_current_epoch()
   AND NOT EXISTS(SELECT 1 FROM public.pickup_reconciledepisodeblock rb WHERE rb.episode_id=ep.id));
$$;

CREATE OR REPLACE FUNCTION public.e3_advance(oid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o public.pickup_operation; receipt public.evidence_receipt; stamp timestamptz;
BEGIN
 SELECT * INTO o FROM public.pickup_operation WHERE id=oid FOR UPDATE;
 IF o.id IS NULL OR o.state NOT IN ('PENDIENTE_ARCHIVO','HABILITADA') THEN RETURN; END IF;
 stamp:=clock_timestamp();
 IF o.state='PENDIENTE_ARCHIVO' AND stamp>=o.protection_deadline THEN
  PERFORM public.e3_incident(oid,'EVIDENCE_TIMEOUT',o.guard_id); RETURN;
 ELSIF o.state='HABILITADA' AND o.permission_expires_at<=stamp THEN
  PERFORM public.e3_incident(oid,'PERMISSION_EXPIRED',o.guard_id); RETURN;
 END IF;
 IF NOT public.e5_door_open() THEN
  PERFORM public.e3_incident(oid,'RECOVERY_SUSPENDED',o.guard_id); RETURN;
 END IF;
 IF NOT public.e3_versions(o.token_id) OR NOT EXISTS(SELECT 1 FROM public.identity_account WHERE id=o.guard_id AND active)
   OR NOT public.e3_clock_ok() THEN
  PERFORM public.e3_incident(oid,'VALIDATION_UNAVAILABLE',o.guard_id); RETURN;
 END IF;
 IF o.state='PENDIENTE_ARCHIVO' THEN
  SELECT r.* INTO receipt FROM public.evidence_receipt r JOIN public.evidence_event e ON e.id=r.event_id AND e.digest=r.digest
   WHERE r.event_id=o.event_id AND r.version_id<>'' AND r.manifest_version<>'' AND r.retained_until>stamp;
  IF receipt.event_id IS NOT NULL AND receipt.verified_at<=o.protection_deadline AND stamp<o.protection_deadline THEN
   UPDATE public.pickup_operation SET state='HABILITADA',enabled_at=stamp,permission_expires_at=stamp+interval '30 seconds' WHERE id=oid;
  ELSIF stamp>=o.protection_deadline THEN
   PERFORM public.e3_incident(oid,'EVIDENCE_TIMEOUT',o.guard_id);
  END IF;
 ELSIF o.permission_expires_at<=stamp THEN
  PERFORM public.e3_incident(oid,'PERMISSION_EXPIRED',o.guard_id);
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.e3_operation_json(oid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('operation_id',o.id,'state',o.state,'server_now',clock_timestamp(),
  'protection_deadline',o.protection_deadline,'permission_expires_at',o.permission_expires_at,
  'may_handover',o.state='HABILITADA' AND o.permission_expires_at>clock_timestamp() AND public.e3_clock_ok() AND public.e5_door_open(),
  'incident_reason',o.incident_reason,'report_result',o.report_result,
  'report_protected',EXISTS(SELECT 1 FROM public.evidence_receipt r WHERE r.event_id=o.report_event_id),
  'event_sequence',e.sequence)
 FROM public.pickup_operation o JOIN public.evidence_event e ON e.id=o.event_id WHERE o.id=oid;
$$;

CREATE OR REPLACE FUNCTION public.e3_issue(action text, correlation uuid, aid uuid, requested timestamptz, token_hash text,
 source_episode uuid, origin_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.identity_account; au public.authorization_authorization; s public.school_roster_student;
 l public.school_roster_link; ep public.pickup_episode; previous public.pickup_token; c public.pickup_command;
 zone text; finish timestamptz; day date; stamp timestamptz; eid uuid; result jsonb; tid uuid:=gen_random_uuid();
 cur_epoch bigint;
 hash text:=encode(sha256(convert_to(jsonb_build_object('action',action,'authorization',aid,'requested',requested,'source',source_episode)::text,'UTF8')),'hex');
BEGIN
 a:=public.e3_actor('PADRE');
 IF NOT public.e5_door_open() THEN RETURN jsonb_build_object('error','DOOR_SUSPENDED'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(correlation::text,30));
 PERFORM public.e3_actor('PADRE');
 IF NOT public.e5_door_open() THEN RETURN jsonb_build_object('error','DOOR_SUSPENDED'); END IF;
 SELECT * INTO c FROM public.pickup_command WHERE id=correlation;
 IF FOUND THEN
  IF c.actor_id<>a.id OR c.digest<>hash THEN RETURN jsonb_build_object('error','CONFLICT'); END IF;
  RETURN c.result||jsonb_build_object('issued',false);
 END IF;
 IF action NOT IN ('ISSUE','RESCHEDULE') OR requested IS NULL OR NOT isfinite(requested)
   OR token_hash IS NULL OR token_hash !~ '^[0-9a-f]{64}$' OR origin_hash IS NULL OR origin_hash !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'invalid pickup input' USING ERRCODE='22023'; END IF;
 IF NOT public.e3_limit('issue:'||a.id::text) OR NOT public.e3_limit('issue-origin:'||origin_hash||':'||a.id::text) THEN
  RETURN jsonb_build_object('error','RATE_LIMITED'); END IF;
 SELECT * INTO au FROM public.authorization_authorization WHERE id=aid;
 SELECT * INTO s FROM public.school_roster_student WHERE id=au.student_id AND active FOR UPDATE;
 SELECT * INTO au FROM public.authorization_authorization WHERE id=aid FOR UPDATE;
 PERFORM public.e3_actor('PADRE');
 IF NOT public.e5_door_open() THEN RETURN jsonb_build_object('error','DOOR_SUSPENDED'); END IF;
 SELECT li.* INTO l FROM public.school_roster_link li JOIN public.school_roster_parent p ON p.id=li.parent_id
  WHERE li.student_id=s.id AND li.active AND li.principal AND p.account_id=a.id;
 stamp:=clock_timestamp();
 IF s.id IS NULL OR l.id IS NULL OR au.created_by_id<>a.id OR au.revoked_at IS NOT NULL
  OR NOT public.e3_clock_ok() OR NOT EXISTS(SELECT 1 FROM public.identity_session se WHERE se.access_hash=current_setting('app.session_hash',true)
   AND se.authenticated_at BETWEEN stamp-interval '5 minutes' AND stamp+interval '30 seconds') THEN
  RETURN jsonb_build_object('error','DENIED'); END IF;
 SELECT timezone INTO zone FROM public.school_roster_site WHERE id=s.site_id;
 day:=(requested AT TIME ZONE zone)::date;
 INSERT INTO public.pickup_episode(id,student_id,local_date) VALUES(gen_random_uuid(),s.id,day) ON CONFLICT(student_id,local_date) DO NOTHING;
 SELECT * INTO ep FROM public.pickup_episode WHERE student_id=s.id AND local_date=day FOR UPDATE;
 IF ep.closed_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.pickup_reconciledepisodeblock rb WHERE rb.episode_id=ep.id) THEN
  RETURN jsonb_build_object('error','CLOSED'); END IF;
 SELECT * INTO previous FROM public.pickup_token WHERE episode_id=ep.id ORDER BY issued_at DESC,id DESC LIMIT 1;
 IF action='ISSUE' AND previous.id IS NOT NULL THEN
  IF previous.authorization_id<>aid OR previous.valid_from<>requested THEN RETURN jsonb_build_object('error','RESCHEDULE_REQUIRED'); END IF;
  finish:=previous.expires_at;
 ELSE
  IF requested<stamp OR requested>stamp+interval '24 hours' THEN RETURN jsonb_build_object('error','INVALID_WINDOW'); END IF;
  SELECT least(requested+interval '15 minutes',(item->>'until')::timestamptz) INTO finish
   FROM jsonb_array_elements(au.schedule) item WHERE requested>=(item->>'from')::timestamptz AND requested<(item->>'until')::timestamptz LIMIT 1;
 END IF;
 IF finish IS NULL OR finish<=stamp OR finish<=requested OR requested>stamp+interval '24 hours' THEN RETURN jsonb_build_object('error','INVALID_WINDOW'); END IF;
 IF action='RESCHEDULE' THEN
  IF source_episode IS NULL OR NOT EXISTS(SELECT 1 FROM public.pickup_episode old JOIN public.pickup_token t ON t.episode_id=old.id
    WHERE old.id=source_episode AND old.student_id=s.id AND old.closed_at IS NULL AND t.authorization_id=aid) THEN
   RETURN jsonb_build_object('error','DENIED'); END IF;
  UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE episode_id=source_episode;
 END IF;
 cur_epoch:=public.e5_current_epoch();
 UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE episode_id=ep.id;
 INSERT INTO public.pickup_token(id,episode_id,authorization_id,authorization_version,token_hash,issued_at,valid_from,expires_at,epoch)
  VALUES(tid,ep.id,aid,au.version,token_hash,stamp,requested,finish,cur_epoch);
 IF NOT public.e3_versions(tid) THEN RAISE EXCEPTION 'pickup denied' USING ERRCODE='42501'; END IF;
 eid:=public.e1_append('QR_'||action,a.id,s.school_id,correlation,jsonb_build_object('episode_id',ep.id,'authorization_id',aid,
  'valid_from',requested,'expires_at',finish,'epoch',cur_epoch,'command_digest',hash));
 result:=jsonb_build_object('episode_id',ep.id,'valid_from',requested,'expires_at',finish,'issued',true,'event_sequence',(SELECT sequence FROM public.evidence_event WHERE id=eid));
 INSERT INTO public.pickup_command(id,actor_id,digest,result) VALUES(correlation,a.id,hash,result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.e3_resolve(token_hash text, origin_hash text, photo_only boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.identity_account; t public.pickup_token; s public.school_roster_student; au public.authorization_authorization;
 result jsonb; stamp timestamptz; ep public.pickup_episode;
BEGIN
 a:=public.e3_actor('GUARDIA');
 IF NOT public.e5_door_open() THEN
  PERFORM public.e1_append('QR_RESOLUTION_DENIED',a.id,a.school_id,gen_random_uuid(),jsonb_build_object('result','DOOR_SUSPENDED'));
  RETURN jsonb_build_object('error','DOOR_SUSPENDED');
 END IF;
 IF origin_hash IS NULL OR origin_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid pickup input' USING ERRCODE='22023'; END IF;
 IF NOT public.e3_limit('scan:'||a.id::text) OR NOT public.e3_limit('scan-origin:'||origin_hash||':'||a.id::text) THEN RETURN jsonb_build_object('error','RATE_LIMITED'); END IF;
 SELECT * INTO t FROM public.pickup_token tk WHERE tk.token_hash=e3_resolve.token_hash;
 SELECT st.* INTO s FROM public.school_roster_student st JOIN public.pickup_episode e ON e.student_id=st.id WHERE e.id=t.episode_id FOR UPDATE OF st;
 SELECT * INTO t FROM public.pickup_token WHERE id=t.id;
 SELECT * INTO ep FROM public.pickup_episode WHERE id=t.episode_id;
 PERFORM public.e3_actor('GUARDIA');
 IF NOT public.e5_door_open() THEN
  PERFORM public.e1_append('QR_RESOLUTION_DENIED',a.id,a.school_id,gen_random_uuid(),jsonb_build_object('result','DOOR_SUSPENDED'));
  RETURN jsonb_build_object('error','DOOR_SUSPENDED');
 END IF;
 stamp:=clock_timestamp();
 IF s.id IS NULL OR s.school_id<>a.school_id OR s.site_id<>a.site_id OR ep.closed_at IS NOT NULL OR t.consumed_at IS NOT NULL
   OR NOT public.e3_versions(t.id) OR NOT public.e3_clock_ok() OR stamp<t.valid_from OR stamp>=t.expires_at THEN
  PERFORM public.e1_append('QR_RESOLUTION_DENIED',a.id,a.school_id,gen_random_uuid(),jsonb_build_object('result','DENIED'));
  RETURN jsonb_build_object('error','DENIED'); END IF;
 SELECT * INTO au FROM public.authorization_authorization WHERE id=t.authorization_id;
 PERFORM public.e1_append('QR_SENSITIVE_READ',a.id,s.school_id,gen_random_uuid(),jsonb_build_object('episode_id',ep.id,'photo',photo_only));
 IF photo_only THEN RETURN (SELECT jsonb_build_object('photo',encode(photo,'base64')) FROM public.authorization_caregiver WHERE id=au.caregiver_id); END IF;
 result:=jsonb_build_object('episode_id',ep.id,'student_name',s.display_name,'valid_from',t.valid_from,'expires_at',t.expires_at,
  'server_now',clock_timestamp(),'caregiver',(SELECT jsonb_build_object('name',name,'document',document) FROM public.authorization_caregiver WHERE id=au.caregiver_id));
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.e3_confirm(correlation uuid, token_hash text, checks jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a public.identity_account; t public.pickup_token; s public.school_roster_student; ep public.pickup_episode;
 c public.pickup_command; eid uuid; deadline timestamptz; hash text; accepted boolean;
BEGIN
 a:=public.e3_actor('GUARDIA');
 IF NOT public.e5_door_open() THEN
  PERFORM public.e1_append('PICKUP_CONFIRMATION_DENIED',a.id,a.school_id,gen_random_uuid(),jsonb_build_object('result','DOOR_SUSPENDED'));
  RETURN jsonb_build_object('error','DOOR_SUSPENDED');
 END IF;
 hash:=encode(sha256(convert_to(jsonb_build_object('action','CONFIRM','token_hash',token_hash,'checks',checks)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(correlation::text,30));
 PERFORM public.e3_actor('GUARDIA');
 SELECT * INTO c FROM public.pickup_command WHERE id=correlation;
 IF FOUND THEN
  IF c.actor_id<>a.id OR c.digest<>hash THEN RETURN jsonb_build_object('error','CONFLICT'); END IF;
  IF c.result ? 'error' THEN RETURN c.result; END IF;
  RETURN jsonb_build_object('operation_id',c.result->>'operation_id');
 END IF;
 IF checks IS NULL OR NOT(checks ?& ARRAY['student','caregiver','document']) OR (SELECT count(*) FROM jsonb_object_keys(checks))<>3
  OR EXISTS(SELECT 1 FROM jsonb_each(checks) x WHERE jsonb_typeof(x.value)<>'boolean') THEN
  RAISE EXCEPTION 'three explicit checks required' USING ERRCODE='22023'; END IF;
 SELECT * INTO t FROM public.pickup_token tk WHERE tk.token_hash=e3_confirm.token_hash;
 SELECT st.* INTO s FROM public.school_roster_student st JOIN public.pickup_episode e ON e.student_id=st.id WHERE e.id=t.episode_id FOR UPDATE OF st;
 SELECT * INTO ep FROM public.pickup_episode WHERE id=t.episode_id FOR UPDATE;
 SELECT * INTO t FROM public.pickup_token WHERE id=t.id FOR UPDATE;
 PERFORM public.e3_actor('GUARDIA');
 IF NOT public.e5_door_open() THEN
  PERFORM public.e1_append('PICKUP_CONFIRMATION_DENIED',a.id,a.school_id,gen_random_uuid(),jsonb_build_object('result','DOOR_SUSPENDED'));
  RETURN jsonb_build_object('error','DOOR_SUSPENDED');
 END IF;
 IF s.id IS NULL OR s.school_id<>a.school_id OR s.site_id<>a.site_id OR ep.closed_at IS NOT NULL OR t.consumed_at IS NOT NULL
   OR NOT public.e3_versions(t.id) OR NOT public.e3_clock_ok() OR clock_timestamp()<t.valid_from OR clock_timestamp()>=t.expires_at THEN
  PERFORM public.e1_append('PICKUP_CONFIRMATION_DENIED',a.id,a.school_id,correlation,jsonb_build_object('result','DENIED'));
  INSERT INTO public.pickup_command(id,actor_id,digest,result) VALUES(correlation,a.id,hash,jsonb_build_object('error','DENIED'));
  RETURN jsonb_build_object('error','DENIED'); END IF;
 accepted:=checks='{"student":true,"caregiver":true,"document":true}'::jsonb;
 UPDATE public.pickup_token SET consumed_at=clock_timestamp() WHERE id=t.id;
 UPDATE public.pickup_episode SET closed_at=clock_timestamp() WHERE id=ep.id;
 eid:=public.e1_append(CASE WHEN accepted THEN 'SALIDA_CONFIRMADA' ELSE 'RETIRO_RECHAZADO' END,a.id,s.school_id,correlation,
  jsonb_build_object('episode_id',ep.id,'authorization_id',t.authorization_id,'checks',checks,'operation_id',correlation));
 SELECT occurred_at+interval '5 seconds' INTO deadline FROM public.evidence_event WHERE id=eid;
 INSERT INTO public.pickup_operation(id,episode_id,token_id,guard_id,event_id,state,protection_deadline,incident_reason,report_result)
  VALUES(correlation,ep.id,t.id,a.id,eid,CASE WHEN accepted THEN 'PENDIENTE_ARCHIVO' ELSE 'INCIDENCIA' END,deadline,
   CASE WHEN accepted THEN '' ELSE 'PHYSICAL_MISMATCH' END,'');
 INSERT INTO public.pickup_command(id,actor_id,digest,result) VALUES(correlation,a.id,hash,jsonb_build_object('operation_id',correlation));
 RETURN jsonb_build_object('operation_id',correlation);
END $$;

-- Private audited recovery commands (retiro_importer only; runtime has zero access).
CREATE FUNCTION public.e5_recovery_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object(
  'epoch',rs.epoch,
  'door_suspended',rs.door_suspended,
  'suspended_reason',rs.suspended_reason,
  'reconciled_sequence',rs.reconciled_sequence,
  'reconciled_digest',rs.reconciled_digest,
  'reconciled_at',rs.reconciled_at,
  'head_sequence',eh.sequence,
  'head_digest',eh.digest,
  'blocked_episodes',(SELECT count(*) FROM public.pickup_reconciledepisodeblock)
 )
 FROM public.pickup_recoverystate rs JOIN public.evidence_head eh ON eh.id=1 WHERE rs.id=1;
$$;

CREATE FUNCTION public.e5_evidence_prefix(max_sequence bigint)
RETURNS TABLE(sequence bigint, event_id uuid, canonical bytea, digest text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT e.sequence, e.id, e.canonical, e.digest
 FROM public.evidence_event e
 WHERE max_sequence IS NULL OR e.sequence<=max_sequence
 ORDER BY e.sequence ASC;
$$;

CREATE FUNCTION public.e5_recovery_suspend(correlation uuid, operator text, approval text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; eid uuid; op record; stamp timestamptz:=clock_timestamp();
BEGIN
 IF operator IS NULL OR length(btrim(operator)) NOT BETWEEN 1 AND 160
  OR approval IS NULL OR length(btrim(approval)) NOT BETWEEN 1 AND 160
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 120 THEN
  RAISE EXCEPTION 'invalid recovery input' USING ERRCODE='22023';
 END IF;
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 UPDATE public.pickup_recoverystate
  SET door_suspended=true, suspended_reason=btrim(reason), reconciled_at=NULL, updated_at=stamp
  WHERE id=1;
 FOR op IN SELECT o.id, ep.student_id FROM public.pickup_operation o JOIN public.pickup_episode ep ON ep.id=o.episode_id
  WHERE o.state IN ('PENDIENTE_ARCHIVO','HABILITADA') ORDER BY ep.student_id, o.id LOOP
  PERFORM 1 FROM public.school_roster_student WHERE id=op.student_id FOR UPDATE;
  PERFORM public.e3_incident(op.id,'RECOVERY_SUSPENDED',NULL);
 END LOOP;
 eid:=public.e1_append('RECOVERY_DOOR_SUSPENDED',NULL,NULL,correlation,
  jsonb_build_object('epoch',rs.epoch,'operator',btrim(operator),'approval',btrim(approval),'reason',btrim(reason),'credential',session_user));
 RETURN jsonb_build_object('door_suspended',true,'epoch',rs.epoch,'event_id',eid);
END $$;

CREATE FUNCTION public.e5_recovery_bump_epoch(correlation uuid, new_epoch bigint, operator text, approval text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; eid uuid; stamp timestamptz:=clock_timestamp();
  revoked_sessions integer; invalidated_tokens integer;
BEGIN
 IF operator IS NULL OR length(btrim(operator)) NOT BETWEEN 1 AND 160
  OR approval IS NULL OR length(btrim(approval)) NOT BETWEEN 1 AND 160
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500
  OR new_epoch IS NULL OR new_epoch < 2 THEN
  RAISE EXCEPTION 'invalid epoch advance' USING ERRCODE='22023';
 END IF;
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 IF NOT rs.door_suspended THEN
  RAISE EXCEPTION 'door must be suspended before advancing epoch' USING ERRCODE='22023';
 END IF;
 IF new_epoch <= rs.epoch THEN
  RAISE EXCEPTION 'new epoch must exceed current epoch' USING ERRCODE='22023';
 END IF;
 UPDATE public.pickup_recoverystate
  SET epoch=new_epoch, reconciled_at=NULL, updated_at=stamp
  WHERE id=1;
 UPDATE public.identity_session SET revoked_at=coalesce(revoked_at,stamp) WHERE epoch<new_epoch AND revoked_at IS NULL;
 GET DIAGNOSTICS revoked_sessions = ROW_COUNT;
 UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE epoch<new_epoch AND invalidated_at IS NULL;
 GET DIAGNOSTICS invalidated_tokens = ROW_COUNT;
 eid:=public.e1_append('RECOVERY_EPOCH_ADVANCED',NULL,NULL,correlation,
  jsonb_build_object('previous_epoch',rs.epoch,'new_epoch',new_epoch,'revoked_sessions',revoked_sessions,
   'invalidated_tokens',invalidated_tokens,'operator',btrim(operator),'approval',btrim(approval),'reason',btrim(reason),'credential',session_user));
 RETURN jsonb_build_object('previous_epoch',rs.epoch,'epoch',new_epoch,'revoked_sessions',revoked_sessions,'invalidated_tokens',invalidated_tokens,'event_id',eid);
END $$;

CREATE FUNCTION public.e5_recovery_apply_external_event(
 ev_id uuid, ev_seq bigint, ev_kind text, ev_actor uuid, ev_school uuid, ev_occurred_at timestamptz,
 ev_correlation uuid, ev_canonical bytea, ev_digest text, ev_previous_digest text,
 r_bucket text, r_key text, r_version text, r_retained_until timestamptz, r_manifest_key text, r_manifest_version text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; head public.evidence_head; payload jsonb; snap jsonb;
  safe_actor uuid; safe_school uuid; ep_id uuid; auth_id uuid; student_id uuid; target_acc uuid;
  missing_ref boolean:=false; stamp timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 IF NOT rs.door_suspended THEN
  RAISE EXCEPTION 'door must be suspended during reconciliation' USING ERRCODE='22023';
 END IF;
 SELECT * INTO head FROM public.evidence_head WHERE id=1 FOR UPDATE;
 IF ev_seq <> head.sequence + 1 OR ev_previous_digest <> head.digest
   OR encode(sha256(ev_canonical),'hex') <> ev_digest
   OR r_version IS NULL OR r_version = '' OR r_manifest_version IS NULL OR r_manifest_version = '' THEN
  RAISE EXCEPTION 'external evidence sequence or digest mismatch' USING ERRCODE='22023';
 END IF;
 payload := convert_from(ev_canonical,'UTF8')::jsonb;
 snap := COALESCE(payload->'snapshot','{}'::jsonb);
 IF ev_actor IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM public.identity_account WHERE id=ev_actor) THEN safe_actor := ev_actor;
  ELSE safe_actor := NULL; missing_ref := true; END IF;
 END IF;
 IF ev_school IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM public.school_roster_school WHERE id=ev_school) THEN safe_school := ev_school;
  ELSE safe_school := NULL; missing_ref := true; END IF;
 END IF;
 INSERT INTO public.evidence_event(id,sequence,kind,actor_id,school_id,occurred_at,correlation_id,canonical,digest,previous_digest)
  VALUES(ev_id,ev_seq,ev_kind,safe_actor,safe_school,ev_occurred_at,ev_correlation,ev_canonical,ev_digest,ev_previous_digest);
 INSERT INTO public.evidence_archivejob(event_id,attempts,available_at,last_error,completed_at)
  VALUES(ev_id,1,ev_occurred_at,'',stamp);
 INSERT INTO public.evidence_receipt(event_id,bucket,key,version_id,digest,retained_until,verified_at,manifest_key,manifest_version)
  VALUES(ev_id,r_bucket,r_key,r_version,ev_digest,r_retained_until,stamp,r_manifest_key,r_manifest_version);
 UPDATE public.evidence_head SET sequence=ev_seq, digest=ev_digest WHERE id=1;

 -- Apply domain safety closures so post-backup pickups/revocations can NEVER be undone.
 IF ev_kind IN ('SALIDA_CONFIRMADA','RETIRO_RECHAZADO') AND snap ? 'episode_id' THEN
  ep_id := (snap->>'episode_id')::uuid;
  UPDATE public.pickup_episode SET closed_at=coalesce(closed_at,ev_occurred_at) WHERE id=ep_id RETURNING public.pickup_episode.student_id INTO student_id;
  UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE episode_id=ep_id;
  IF snap ? 'authorization_id' THEN
   auth_id := (snap->>'authorization_id')::uuid;
   UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE authorization_id=auth_id AND episode_id=ep_id;
  END IF;
  INSERT INTO public.pickup_reconciledepisodeblock(episode_id,student_id,external_event_id,external_sequence,external_kind,reconciled_epoch,reconciled_at)
   VALUES(ep_id,student_id,ev_id,ev_seq,ev_kind,rs.epoch,stamp)
   ON CONFLICT (episode_id) DO NOTHING;
 ELSIF ev_kind='AUTHORIZATION_REVOKED' AND snap ? 'authorization_id' THEN
  auth_id := (snap->>'authorization_id')::uuid;
  UPDATE public.authorization_authorization SET revoked_at=coalesce(revoked_at,ev_occurred_at), version=version+1 WHERE id=auth_id;
  UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE authorization_id=auth_id;
 ELSIF ev_kind IN ('ACCOUNT_DEACTIVATED','SYNTHETIC_FIXTURE_ACCOUNT_REVOKE') AND snap ? 'target_account_id' THEN
  target_acc := (snap->>'target_account_id')::uuid;
  UPDATE public.identity_account SET active=false WHERE id=target_acc;
  UPDATE public.identity_session SET revoked_at=coalesce(revoked_at,stamp) WHERE account_id=target_acc AND revoked_at IS NULL;
 END IF;
 RETURN jsonb_build_object('applied_sequence',ev_seq,'kind',ev_kind,'missing_reference',missing_ref);
END $$;

CREATE FUNCTION public.e5_recovery_mark_reconciled(correlation uuid, expected_sequence bigint, expected_digest text, operator text, approval text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; head public.evidence_head; eid uuid; stamp timestamptz:=clock_timestamp();
BEGIN
 IF operator IS NULL OR length(btrim(operator)) NOT BETWEEN 1 AND 160
  OR approval IS NULL OR length(btrim(approval)) NOT BETWEEN 1 AND 160
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500
  OR expected_sequence IS NULL OR expected_sequence < 1
  OR expected_digest IS NULL OR expected_digest !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'invalid reconciliation mark' USING ERRCODE='22023';
 END IF;
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 SELECT * INTO head FROM public.evidence_head WHERE id=1 FOR UPDATE;
 IF NOT rs.door_suspended THEN
  RAISE EXCEPTION 'door must be suspended to mark reconciliation' USING ERRCODE='22023';
 END IF;
 IF head.sequence <> expected_sequence OR head.digest <> expected_digest THEN
  RAISE EXCEPTION 'evidence head diverges from external anchor' USING ERRCODE='22023';
 END IF;
 UPDATE public.pickup_recoverystate
  SET reconciled_sequence=expected_sequence, reconciled_digest=expected_digest, reconciled_at=stamp, updated_at=stamp
  WHERE id=1;
 eid:=public.e1_append('RECOVERY_RECONCILED',NULL,NULL,correlation,
  jsonb_build_object('epoch',rs.epoch,'reconciled_sequence',expected_sequence,'reconciled_digest',expected_digest,
   'operator',btrim(operator),'approval',btrim(approval),'reason',btrim(reason),'credential',session_user));
 RETURN jsonb_build_object('epoch',rs.epoch,'reconciled_sequence',expected_sequence,'reconciled_digest',expected_digest,'event_id',eid);
END $$;

CREATE FUNCTION public.e5_recovery_resume(correlation uuid, operator text, approval text, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; head public.evidence_head; eid uuid; stamp timestamptz:=clock_timestamp();
BEGIN
 IF operator IS NULL OR length(btrim(operator)) NOT BETWEEN 1 AND 160
  OR approval IS NULL OR length(btrim(approval)) NOT BETWEEN 1 AND 160
  OR reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 500 THEN
  RAISE EXCEPTION 'invalid recovery resume' USING ERRCODE='22023';
 END IF;
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 SELECT * INTO head FROM public.evidence_head WHERE id=1 FOR UPDATE;
 IF NOT rs.door_suspended THEN
  RAISE EXCEPTION 'door is not suspended' USING ERRCODE='22023';
 END IF;
 IF rs.reconciled_at IS NULL OR rs.reconciled_sequence < 1 OR head.sequence < rs.reconciled_sequence THEN
  RAISE EXCEPTION 'reconciliation required before reopening door' USING ERRCODE='22023';
 END IF;
 UPDATE public.pickup_recoverystate
  SET door_suspended=false, suspended_reason='', updated_at=stamp
  WHERE id=1;
 eid:=public.e1_append('RECOVERY_DOOR_RESUMED',NULL,NULL,correlation,
  jsonb_build_object('epoch',rs.epoch,'reconciled_sequence',rs.reconciled_sequence,
   'operator',btrim(operator),'approval',btrim(approval),'reason',btrim(reason),'credential',session_user));
 RETURN jsonb_build_object('door_suspended',false,'epoch',rs.epoch,'reconciled_sequence',rs.reconciled_sequence,'event_id',eid);
END $$;

CREATE FUNCTION public.e5_recovery_prepare_restore(new_epoch bigint, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rs public.pickup_recoverystate; head public.evidence_head; stamp timestamptz:=clock_timestamp();
  revoked_sessions integer; invalidated_tokens integer;
BEGIN
 IF reason IS NULL OR length(btrim(reason)) NOT BETWEEN 1 AND 120
  OR new_epoch IS NULL OR new_epoch < 2 THEN
  RAISE EXCEPTION 'invalid restore preparation' USING ERRCODE='22023';
 END IF;
 SELECT * INTO rs FROM public.pickup_recoverystate WHERE id=1 FOR UPDATE;
 SELECT * INTO head FROM public.evidence_head WHERE id=1 FOR UPDATE;
 IF new_epoch <= rs.epoch THEN
  RAISE EXCEPTION 'new epoch must exceed current epoch' USING ERRCODE='22023';
 END IF;
 UPDATE public.pickup_recoverystate
  SET door_suspended=true, suspended_reason=btrim(reason), epoch=new_epoch, reconciled_at=NULL, updated_at=stamp
  WHERE id=1;
 UPDATE public.identity_session SET revoked_at=coalesce(revoked_at,stamp) WHERE epoch<new_epoch AND revoked_at IS NULL;
 GET DIAGNOSTICS revoked_sessions = ROW_COUNT;
 UPDATE public.pickup_token SET invalidated_at=coalesce(invalidated_at,stamp) WHERE epoch<new_epoch AND invalidated_at IS NULL;
 GET DIAGNOSTICS invalidated_tokens = ROW_COUNT;
 RETURN jsonb_build_object(
  'previous_epoch',rs.epoch,
  'epoch',new_epoch,
  'head_sequence',head.sequence,
  'head_digest',head.digest,
  'revoked_sessions',revoked_sessions,
  'invalidated_tokens',invalidated_tokens
 );
END $$;

DO $$ DECLARE fn record;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'e5_%' LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',fn.signature);
  EXECUTE format('ALTER FUNCTION %s OWNER TO retiro_evidence_writer',fn.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.e5_current_epoch(), public.e5_door_open() TO retiro_runtime, retiro_archiver, retiro_importer;
GRANT EXECUTE ON FUNCTION public.e5_recovery_status() TO retiro_importer, retiro_archiver;
GRANT EXECUTE ON FUNCTION public.e5_evidence_prefix(bigint),
 public.e5_recovery_prepare_restore(bigint,text),
 public.e5_recovery_suspend(uuid,text,text,text),
 public.e5_recovery_bump_epoch(uuid,bigint,text,text,text),
 public.e5_recovery_apply_external_event(uuid,bigint,text,uuid,uuid,timestamptz,uuid,bytea,text,text,text,text,text,timestamptz,text,text),
 public.e5_recovery_mark_reconciled(uuid,bigint,text,text,text,text),
 public.e5_recovery_resume(uuid,text,text,text) TO retiro_importer;
