CREATE TABLE "game_save_migrations" (
	"user_id" uuid NOT NULL,
	"migration_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_save_migrations_user_id_migration_id_pk" PRIMARY KEY("user_id","migration_id")
);
--> statement-breakpoint
ALTER TABLE "game_save_migrations" ADD CONSTRAINT "game_save_migrations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;