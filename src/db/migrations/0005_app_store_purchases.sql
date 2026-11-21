CREATE TABLE "app_store_purchases" (
	"environment" text NOT NULL,
	"transaction_id" text NOT NULL,
	"user_id" uuid,
	"product_id" text NOT NULL,
	"gems" integer NOT NULL,
	"purchased_at" timestamp with time zone NOT NULL,
	"credited_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	CONSTRAINT "app_store_purchases_environment_transaction_id_pk" PRIMARY KEY("environment","transaction_id"),
	CONSTRAINT "app_store_purchase_environment" CHECK ("app_store_purchases"."environment" in ('Sandbox', 'Production')),
	CONSTRAINT "app_store_purchase_gems" CHECK ("app_store_purchases"."gems" in (100, 250, 600, 1500))
);
--> statement-breakpoint
ALTER TABLE "app_store_purchases" ADD CONSTRAINT "app_store_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_store_purchases_owner_date" ON "app_store_purchases" USING btree ("user_id","environment","purchased_at");