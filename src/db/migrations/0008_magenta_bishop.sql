ALTER TABLE "users" ADD COLUMN "guest_request_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_guest_request_hash_unique" UNIQUE("guest_request_hash");