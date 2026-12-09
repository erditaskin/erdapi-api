ALTER TABLE "ranking_name_notices" ADD COLUMN "previous_name" text;--> statement-breakpoint
ALTER TABLE "ranking_name_notices" ADD COLUMN "assigned_name" text;--> statement-breakpoint
UPDATE public.ranking_name_notices AS notice
SET previous_name = historical.name, assigned_name = 'Oyuncu' || profile.number
FROM public.ranking_profiles AS profile,
  (SELECT DISTINCT ON (target_id, resolved_at) target_id, resolved_at, name
   FROM public.ranking_name_reports WHERE resolved_at IS NOT NULL
   ORDER BY target_id, resolved_at, created_at, id) AS historical
WHERE notice.user_id = profile.user_id
  AND historical.target_id = notice.user_id AND historical.resolved_at = notice.created_at;
--> statement-breakpoint
CREATE FUNCTION public.capture_masterland_name_reset()
RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  SELECT r.name INTO NEW.previous_name
  FROM public.ranking_name_reports r
  WHERE r.target_id=NEW.user_id AND r.resolved_at=NEW.created_at
  ORDER BY r.created_at,r.id LIMIT 1;
  SELECT p.username INTO NEW.assigned_name FROM public.ranking_profiles p WHERE p.user_id=NEW.user_id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER capture_masterland_name_reset BEFORE INSERT ON public.ranking_name_notices
FOR EACH ROW EXECUTE FUNCTION public.capture_masterland_name_reset();
--> statement-breakpoint
CREATE FUNCTION public.evopanel_masterland_name_reset_history(page_offset integer)
RETURNS TABLE(id uuid, player integer, previous_name text, assigned_name text, reset_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog AS $$
  SELECT n.id,p.number,n.previous_name,n.assigned_name,n.created_at
  FROM public.ranking_name_notices n JOIN public.ranking_profiles p ON p.user_id=n.user_id
  ORDER BY n.created_at DESC,n.id DESC
  LIMIT 51 OFFSET greatest(page_offset,0)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.evopanel_masterland_name_reset_history(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
DECLARE panel_role text;
BEGIN
  FOREACH panel_role IN ARRAY ARRAY['evopanel_reader','masterland_moderation_qa_panel'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=panel_role) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.evopanel_masterland_name_reset_history(integer) TO %I',panel_role);
    END IF;
  END LOOP;
END
$$;
