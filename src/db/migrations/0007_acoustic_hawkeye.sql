CREATE TABLE "ranking_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"number" serial NOT NULL,
	"username" text,
	"username_key" text,
	"avatar" integer DEFAULT 3 NOT NULL,
	CONSTRAINT "ranking_profiles_number_unique" UNIQUE("number"),
	CONSTRAINT "ranking_profiles_username_key_unique" UNIQUE("username_key"),
	CONSTRAINT "ranking_avatar" CHECK ("ranking_profiles"."avatar" between 0 and 8)
);
--> statement-breakpoint
ALTER TABLE "ranking_profiles" ADD CONSTRAINT "ranking_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;