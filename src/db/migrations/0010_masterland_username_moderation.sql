CREATE TABLE "ranking_name_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ranking_name_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"name" text NOT NULL,
	"revision" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid
);
--> statement-breakpoint
ALTER TABLE "ranking_profiles" ADD COLUMN "name_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ranking_name_notices" ADD CONSTRAINT "ranking_name_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ranking_name_reports" ADD CONSTRAINT "ranking_name_reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ranking_name_reports" ADD CONSTRAINT "ranking_name_reports_target_id_users_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ranking_name_notices_unread" ON "ranking_name_notices" USING btree ("user_id","created_at") WHERE "ranking_name_notices"."read_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ranking_name_report_once" ON "ranking_name_reports" USING btree ("reporter_id","target_id","revision");--> statement-breakpoint
CREATE INDEX "ranking_name_reports_pending" ON "ranking_name_reports" USING btree ("created_at") WHERE "ranking_name_reports"."resolved_at" is null;--> statement-breakpoint
CREATE FUNCTION public.evopanel_masterland_name_reports()
RETURNS TABLE(id uuid, player integer, name text, created_at timestamptz, reports integer, current_name boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog AS $$
  SELECT DISTINCT ON (r.target_id, r.revision)
    r.id, p.number, r.name, r.created_at,
    count(*) OVER (PARTITION BY r.target_id, r.revision)::integer,
    p.name_revision = r.revision
  FROM public.ranking_name_reports r JOIN public.ranking_profiles p ON p.user_id=r.target_id
  JOIN public.users u ON u.id=p.user_id
  WHERE r.resolved_at IS NULL AND NOT u.deleted AND u.status='active'
  ORDER BY r.target_id, r.revision, r.created_at, r.id
$$;
--> statement-breakpoint
CREATE FUNCTION public.evopanel_masterland_reset_name(report uuid, moderator uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
DECLARE
  item public.ranking_name_reports%ROWTYPE;
  profile public.ranking_profiles%ROWTYPE;
  fallback text;
BEGIN
  SELECT * INTO item FROM public.ranking_name_reports WHERE id=report AND resolved_at IS NULL;
  IF NOT FOUND THEN RETURN 'missing'; END IF;

  PERFORM id FROM public.users WHERE id=item.target_id AND NOT deleted AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  SELECT * INTO profile FROM public.ranking_profiles WHERE user_id=item.target_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;

  IF profile.name_revision <> item.revision OR profile.username IS DISTINCT FROM item.name THEN
    UPDATE public.ranking_name_reports SET resolved_at=now(), resolved_by=moderator
    WHERE target_id=item.target_id AND revision=item.revision AND resolved_at IS NULL;
    RETURN 'stale';
  END IF;

  fallback := 'Oyuncu' || profile.number;
  UPDATE public.ranking_profiles SET username=fallback, username_key=lower(fallback), name_revision=name_revision+1
  WHERE user_id=item.target_id;

  UPDATE public.ranking_name_reports SET resolved_at=now(), resolved_by=moderator
  WHERE target_id=item.target_id AND revision=item.revision AND resolved_at IS NULL;
  INSERT INTO public.ranking_name_notices (user_id) VALUES (item.target_id);
  RETURN 'reset';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.evopanel_masterland_name_reports(), public.evopanel_masterland_reset_name(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='evopanel_reader') THEN
    GRANT EXECUTE ON FUNCTION public.evopanel_masterland_name_reports(), public.evopanel_masterland_reset_name(uuid,uuid) TO evopanel_reader;
  END IF;
END
$$;
