-- Upgrade records work, never contacts object storage or copies a blob.
-- The private API worker receives only the next queued row. No storage key,
-- tenant, activity or version can be requested by the caller.
CREATE TABLE public.learning_media_backfill (
    is_version boolean NOT NULL,
    owner_id uuid NOT NULL,
    lesson_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    role varchar(16) NOT NULL,
    content_hash varchar(64) NOT NULL,
    tenant_id uuid NOT NULL,
    content_type text NOT NULL,
    available_at timestamptz NOT NULL DEFAULT now(),
    lease uuid UNIQUE,
    failures integer NOT NULL DEFAULT 0,
    committing boolean NOT NULL DEFAULT false,
    PRIMARY KEY (is_version,owner_id,role,content_hash,lesson_id)
);
ALTER TABLE public.learning_media_backfill ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_media_backfill FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.learning_media_backfill FROM PUBLIC, asalab_app;
CREATE INDEX learning_media_backfill_ready ON public.learning_media_backfill(available_at);

-- A library copy can occur between the initial scan and the final handoff.
-- Match the existing envelope even when the object belongs to a source school.
CREATE FUNCTION public.learning_media_inline(data bytea) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT CASE WHEN octet_length(data) IN (58,74)
   THEN substring(data FROM 1 FOR 6) <> decode('004153414d01','hex')
   ELSE true END
$$;

CREATE FUNCTION public.learning_media_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE source_id uuid;
BEGIN
  IF TG_ARGV[0]='version' THEN source_id:=NEW.activity_version_id;
  ELSE source_id:=NEW.activity_id; END IF;
  INSERT INTO public.learning_media_backfill
    (is_version,owner_id,role,content_hash,tenant_id,content_type)
  VALUES (TG_ARGV[0]='version',
    source_id,
    NEW.role,NEW.content_hash,NEW.tenant_id,NEW.content_type)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_media_enqueue() FROM PUBLIC;

CREATE TRIGGER learning_queue_draft_media
 AFTER INSERT OR UPDATE OF bytes ON public.learning_activity_draft_media
 FOR EACH ROW WHEN (public.learning_media_inline(NEW.bytes))
 EXECUTE FUNCTION public.learning_media_enqueue('draft');
CREATE TRIGGER learning_queue_version_media
 AFTER INSERT ON public.learning_activity_version_media
 FOR EACH ROW WHEN (public.learning_media_inline(NEW.bytes))
 EXECUTE FUNCTION public.learning_media_enqueue('version');

INSERT INTO public.learning_media_backfill
  (is_version,owner_id,role,content_hash,tenant_id,content_type)
SELECT false,activity_id,role,content_hash,tenant_id,content_type
FROM public.learning_activity_draft_media WHERE public.learning_media_inline(bytes)
UNION ALL
SELECT true,activity_version_id,role,content_hash,tenant_id,content_type
FROM public.learning_activity_version_media WHERE public.learning_media_inline(bytes)
ON CONFLICT DO NOTHING;

-- Pre-block assignments and lesson snapshots use three other image columns.
-- Their CHECK constraints require at least 64 bytes. Append the original
-- 16-byte outline cache key to the same 58-byte descriptor. That historical
-- key never controls integrity or authorization (the object still uses SHA-256).
CREATE FUNCTION public.learning_legacy_outline_key(data bytea) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $
 SELECT CASE WHEN octet_length(data)=74 AND NOT public.learning_media_inline(data)
   THEN encode(substring(data FROM 59 FOR 16),'hex')
   ELSE md5(encode(data,'base64')) END
$;

CREATE FUNCTION public.learning_legacy_image_identity(data bytea) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $
 SELECT CASE WHEN octet_length(data)=74 AND NOT public.learning_media_inline(data)
   THEN substring(data FROM 23 FOR 32) ELSE public.digest(data,'sha256') END
$;

-- Keep the existing snapshot builder, publication logic and permissions
-- intact. Fail the migration if their exact legacy expressions have changed.
DO $upgrade$
DECLARE target regprocedure; definition text; updated text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
      'public.course_snapshot_build(uuid)'::regprocedure,
      'public.course_publish(uuid,uuid)'::regprocedure] LOOP
    definition:=pg_get_functiondef(target);
    updated:=replace(replace(definition,
      'md5(encode(task.sample_bytes,''base64''))','public.learning_legacy_outline_key(task.sample_bytes)'),
      'md5(encode(task.sample_bytes, ''base64''))','public.learning_legacy_outline_key(task.sample_bytes)');
    IF definition=updated THEN RAISE EXCEPTION 'Missing legacy outline expression in %',target; END IF;
    EXECUTE updated;
  END LOOP;
  definition:=pg_get_functiondef('public.course_legacy_assignment_draft_changed()'::regprocedure);
  updated:=replace(replace(definition,
    'NEW.sample_bytes,NEW.sample_content_type','public.learning_legacy_image_identity(NEW.sample_bytes),NEW.sample_content_type'),
    'OLD.sample_bytes,OLD.sample_content_type','public.learning_legacy_image_identity(OLD.sample_bytes),OLD.sample_content_type');
  IF strpos(updated,'public.learning_legacy_image_identity(NEW.sample_bytes)')=0
     OR strpos(updated,'public.learning_legacy_image_identity(OLD.sample_bytes)')=0 THEN
    RAISE EXCEPTION 'Missing legacy sample comparison';
  END IF;
  EXECUTE updated;
END;
$upgrade$;

CREATE FUNCTION public.learning_legacy_image_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $
DECLARE item uuid; scope_id uuid; slot uuid:='00000000-0000-0000-0000-000000000000';
        mime text; data bytea;
BEGIN
  IF TG_ARGV[0]='old-task' THEN
    item:=NEW.id; scope_id:=NEW.tenant_id; data:=NEW.sample_bytes; mime:=NEW.sample_content_type;
  ELSIF TG_ARGV[0]='old-image' THEN
    item:=NEW.id; scope_id:=NEW.tenant_id; data:=NEW.bytes; mime:=NEW.content_type;
  ELSE
    item:=NEW.version_id; slot:=NEW.source_lesson_id; data:=NEW.sample_bytes; mime:=NEW.content_type;
    SELECT v.tenant_id INTO STRICT scope_id FROM public.course_versions v WHERE v.id=item;
  END IF;
  IF data IS NOT NULL AND public.learning_media_inline(data) THEN
    INSERT INTO public.learning_media_backfill
      (is_version,owner_id,role,content_hash,tenant_id,content_type,lesson_id)
    VALUES (false,item,TG_ARGV[0],encode(public.digest(data,'sha256'),'hex'),scope_id,mime,slot)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$;
REVOKE ALL ON FUNCTION public.learning_legacy_image_enqueue(),public.learning_legacy_outline_key(bytea),
 public.learning_legacy_image_identity(bytea) FROM PUBLIC;

CREATE TRIGGER learning_queue_task_sample AFTER INSERT OR UPDATE OF sample_bytes
 ON public.teacher_assignments FOR EACH ROW WHEN (NEW.sample_bytes IS NOT NULL)
 EXECUTE FUNCTION public.learning_legacy_image_enqueue('old-task');
CREATE TRIGGER learning_queue_inline_image AFTER INSERT OR UPDATE OF bytes
 ON public.teacher_assignment_images FOR EACH ROW
 EXECUTE FUNCTION public.learning_legacy_image_enqueue('old-image');
CREATE TRIGGER learning_queue_course_sample AFTER INSERT OR UPDATE OF sample_bytes
 ON public.course_version_media FOR EACH ROW
 EXECUTE FUNCTION public.learning_legacy_image_enqueue('old-course');

INSERT INTO public.learning_media_backfill
 (is_version,owner_id,role,content_hash,tenant_id,content_type)
 SELECT false,id,'old-task',encode(public.digest(sample_bytes,'sha256'),'hex'),tenant_id,sample_content_type
   FROM public.teacher_assignments WHERE sample_bytes IS NOT NULL AND public.learning_media_inline(sample_bytes)
 UNION ALL
 SELECT false,id,'old-image',encode(public.digest(bytes,'sha256'),'hex'),tenant_id,content_type
   FROM public.teacher_assignment_images WHERE public.learning_media_inline(bytes)
 ON CONFLICT DO NOTHING;
INSERT INTO public.learning_media_backfill
 (is_version,owner_id,role,content_hash,tenant_id,content_type,lesson_id)
 SELECT false,m.version_id,'old-course',encode(public.digest(m.sample_bytes,'sha256'),'hex'),
    v.tenant_id,m.content_type,m.source_lesson_id
   FROM public.course_version_media m JOIN public.course_versions v ON v.id=m.version_id
   WHERE public.learning_media_inline(m.sample_bytes)
 ON CONFLICT DO NOTHING;

-- One short transaction, not a row lock held over networking or FFmpeg.
CREATE FUNCTION public.learning_media_claim()
RETURNS TABLE(token uuid,scope_id uuid,sha text,mime text,payload bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job public.learning_media_backfill%ROWTYPE;
BEGIN
  SELECT * INTO job FROM public.learning_media_backfill
    WHERE available_at<=statement_timestamp()
    ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  token:=gen_random_uuid();
  scope_id:=job.tenant_id; sha:=job.content_hash; mime:=job.content_type;
  IF job.role='old-task' THEN
    SELECT m.sample_bytes INTO payload FROM public.teacher_assignments m
      WHERE m.id=job.owner_id AND m.tenant_id=job.tenant_id AND m.sample_content_type=job.content_type
        AND public.learning_legacy_image_identity(m.sample_bytes)=decode(job.content_hash,'hex');
  ELSIF job.role='old-image' THEN
    SELECT m.bytes INTO payload FROM public.teacher_assignment_images m
      WHERE m.id=job.owner_id AND m.tenant_id=job.tenant_id AND m.content_type=job.content_type
        AND public.learning_legacy_image_identity(m.bytes)=decode(job.content_hash,'hex');
  ELSIF job.role='old-course' THEN
    SELECT m.sample_bytes INTO payload FROM public.course_version_media m
      JOIN public.course_versions v ON v.id=m.version_id AND v.tenant_id=job.tenant_id
      WHERE m.version_id=job.owner_id AND m.source_lesson_id=job.lesson_id AND m.content_type=job.content_type
        AND public.learning_legacy_image_identity(m.sample_bytes)=decode(job.content_hash,'hex');
  ELSIF job.is_version THEN
    SELECT m.bytes INTO payload FROM public.learning_activity_version_media m
      WHERE m.activity_version_id=job.owner_id AND m.tenant_id=job.tenant_id
        AND m.role=job.role AND m.content_hash=job.content_hash AND m.content_type=job.content_type;
  ELSE
    SELECT m.bytes INTO payload FROM public.learning_activity_draft_media m
      WHERE m.activity_id=job.owner_id AND m.tenant_id=job.tenant_id
        AND m.role=job.role AND m.content_hash=job.content_hash AND m.content_type=job.content_type;
  END IF;
  IF payload IS NULL OR NOT public.learning_media_inline(payload) THEN
    -- Superseded or removed in the editor. Do not retain a stale lease.
    DELETE FROM public.learning_media_backfill WHERE lesson_id=job.lesson_id AND is_version=job.is_version
      AND owner_id=job.owner_id AND role=job.role AND content_hash=job.content_hash;
    payload:=NULL;
  ELSE
    UPDATE public.learning_media_backfill SET lease=token,
      available_at=clock_timestamp()+interval '3 minutes'
      WHERE lesson_id=job.lesson_id AND is_version=job.is_version AND owner_id=job.owner_id
        AND role=job.role AND content_hash=job.content_hash;
  END IF;
  RETURN NEXT;
END;
$$;

CREATE FUNCTION public.learning_media_renew(p_token uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH renewed AS (
    UPDATE public.learning_media_backfill
    SET available_at=clock_timestamp()+interval '3 minutes'
    WHERE lease=p_token AND available_at>clock_timestamp() RETURNING 1
 ) SELECT EXISTS (SELECT FROM renewed)
$$;

-- A version's logical content is immutable. The only representation change
-- permitted is the exact descriptor of its own bytes, inside finish() below.
CREATE FUNCTION public.learning_media_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE expected public.learning_activity_version_media%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' AND public.learning_media_inline(OLD.bytes) AND EXISTS (
    SELECT FROM public.learning_media_backfill j WHERE j.committing AND j.is_version
      AND j.owner_id=OLD.activity_version_id AND j.tenant_id=OLD.tenant_id
      AND j.role=OLD.role AND j.content_hash=OLD.content_hash AND j.content_type=OLD.content_type
  ) THEN
    expected:=OLD;
    expected.bytes:=decode('004153414d01','hex')||uuid_send(OLD.tenant_id)
      ||decode(OLD.content_hash,'hex')||int4send(octet_length(OLD.bytes));
    IF NEW IS NOT DISTINCT FROM expected THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_media_version_guard() FROM PUBLIC;
CREATE OR REPLACE TRIGGER learning_activity_version_media_immutable
 BEFORE UPDATE OR DELETE ON public.learning_activity_version_media
 FOR EACH ROW EXECUTE FUNCTION public.learning_media_version_guard();

-- NULL means retry. An expired/replaced lease cannot commit. Check the real
-- digest again so a concurrent author edit can never inherit a stale object.
CREATE FUNCTION public.learning_media_finish(p_token uuid,p_ref bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job public.learning_media_backfill%ROWTYPE; moved boolean;
BEGIN
  SELECT * INTO job FROM public.learning_media_backfill
    WHERE lease=p_token AND available_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_ref IS NULL THEN
    UPDATE public.learning_media_backfill SET lease=NULL,failures=failures+1,
      available_at=clock_timestamp()+interval '1 minute'*least(60,1<<least(6,failures))
      WHERE lease=p_token;
    RETURN false;
  END IF;
  IF NOT public.learning_media_reference(p_ref,job.tenant_id)
    OR public.learning_media_hash(p_ref)<>job.content_hash THEN
    RAISE EXCEPTION 'Invalid media handoff';
  END IF;
  IF job.role='old-task' THEN
    UPDATE public.teacher_assignments m
    SET sample_bytes=p_ref||decode(public.learning_legacy_outline_key(m.sample_bytes),'hex')
    WHERE m.id=job.owner_id AND m.tenant_id=job.tenant_id AND m.sample_content_type=job.content_type
      AND public.learning_media_inline(m.sample_bytes)
      AND int4send(octet_length(m.sample_bytes))=substring(p_ref FROM 55 FOR 4)
      AND public.digest(m.sample_bytes,'sha256')=substring(p_ref FROM 23 FOR 32);
  ELSIF job.role='old-image' THEN
    UPDATE public.teacher_assignment_images m
    SET bytes=p_ref||decode(public.learning_legacy_outline_key(m.bytes),'hex')
    WHERE m.id=job.owner_id AND m.tenant_id=job.tenant_id AND m.content_type=job.content_type
      AND public.learning_media_inline(m.bytes)
      AND int4send(octet_length(m.bytes))=substring(p_ref FROM 55 FOR 4)
      AND public.digest(m.bytes,'sha256')=substring(p_ref FROM 23 FOR 32);
  ELSIF job.role='old-course' THEN
    UPDATE public.course_version_media m
    SET sample_bytes=p_ref||decode(public.learning_legacy_outline_key(m.sample_bytes),'hex')
    FROM public.course_versions v
    WHERE v.id=m.version_id AND v.tenant_id=job.tenant_id AND m.version_id=job.owner_id
      AND m.source_lesson_id=job.lesson_id AND m.content_type=job.content_type
      AND public.learning_media_inline(m.sample_bytes)
      AND int4send(octet_length(m.sample_bytes))=substring(p_ref FROM 55 FOR 4)
      AND public.digest(m.sample_bytes,'sha256')=substring(p_ref FROM 23 FOR 32);
  ELSIF job.is_version THEN
    UPDATE public.learning_media_backfill SET committing=true WHERE lease=p_token;
    UPDATE public.learning_activity_version_media m SET bytes=p_ref
      WHERE m.activity_version_id=job.owner_id AND m.tenant_id=job.tenant_id
        AND m.role=job.role AND m.content_hash=job.content_hash AND m.content_type=job.content_type
        AND public.learning_media_inline(m.bytes)
        AND int4send(octet_length(m.bytes))=substring(p_ref FROM 55 FOR 4)
        AND public.digest(m.bytes,'sha256')=substring(p_ref FROM 23 FOR 32);
  ELSE
    UPDATE public.learning_activity_draft_media m SET bytes=p_ref
      WHERE m.activity_id=job.owner_id AND m.tenant_id=job.tenant_id
        AND m.role=job.role AND m.content_hash=job.content_hash AND m.content_type=job.content_type
        AND public.learning_media_inline(m.bytes)
        AND int4send(octet_length(m.bytes))=substring(p_ref FROM 55 FOR 4)
        AND public.digest(m.bytes,'sha256')=substring(p_ref FROM 23 FOR 32);
  END IF;
  moved:=FOUND;
  DELETE FROM public.learning_media_backfill WHERE lease=p_token;
  RETURN moved;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_media_inline(bytea), public.learning_media_claim(),
  public.learning_media_renew(uuid), public.learning_media_finish(uuid,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.learning_media_claim(), public.learning_media_renew(uuid),
  public.learning_media_finish(uuid,bytea) TO asalab_app;
