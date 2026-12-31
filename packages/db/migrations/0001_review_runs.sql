CREATE TABLE "review_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "review_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"repository_id" integer NOT NULL,
	"pr_number" integer NOT NULL,
	"head_sha" text NOT NULL,
	"prompt_version" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"github_review_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "review_runs_status_check" CHECK ("review_runs"."status" IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "review_runs" ADD CONSTRAINT "review_runs_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "review_runs_once_per_commit" ON "review_runs" USING btree ("repository_id","pr_number","head_sha","prompt_version") WHERE "review_runs"."status" NOT IN ('failed', 'cancelled');--> statement-breakpoint
CREATE INDEX "review_runs_pull_request_idx" ON "review_runs" USING btree ("repository_id","pr_number");