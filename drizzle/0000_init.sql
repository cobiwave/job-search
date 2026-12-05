CREATE TABLE `gmail_processed` (
	`message_id` text PRIMARY KEY NOT NULL,
	`sender` text NOT NULL,
	`jobs_found` integer DEFAULT 0 NOT NULL,
	`processed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`company` text NOT NULL,
	`company_country` text,
	`title` text NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`remote` text NOT NULL,
	`url` text NOT NULL,
	`url_normalized` text NOT NULL,
	`company_title_key` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`posted_at` integer,
	`first_seen_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`rule_score` integer,
	`rule_reasons` text,
	`discard_reason` text,
	`user_status` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_url_normalized_unique` ON `jobs` (`url_normalized`);--> statement-breakpoint
CREATE INDEX `jobs_company_title_idx` ON `jobs` (`company_title_key`);--> statement-breakpoint
CREATE INDEX `jobs_status_idx` ON `jobs` (`status`);--> statement-breakpoint
CREATE INDEX `jobs_first_seen_idx` ON `jobs` (`first_seen_at`);--> statement-breakpoint
CREATE TABLE `llm_scores` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` text NOT NULL,
	`model` text NOT NULL,
	`score` integer NOT NULL,
	`final_score` integer NOT NULL,
	`eligible_from_argentina` integer,
	`employment_type` text NOT NULL,
	`timezone_fit` text NOT NULL,
	`seniority` text NOT NULL,
	`pros` text NOT NULL,
	`cons` text NOT NULL,
	`summary` text NOT NULL,
	`prompt_tokens` integer NOT NULL,
	`completion_tokens` integer NOT NULL,
	`cost_usd` real NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `llm_scores_job_idx` ON `llm_scores` (`job_id`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` text NOT NULL,
	`sent_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`telegram_message_id` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_job_id_unique` ON `notifications` (`job_id`);--> statement-breakpoint
CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`dry_run` integer NOT NULL,
	`sources` text,
	`new_jobs` integer DEFAULT 0 NOT NULL,
	`passed_rules` integer DEFAULT 0 NOT NULL,
	`llm_scored` integer DEFAULT 0 NOT NULL,
	`notified` integer DEFAULT 0 NOT NULL,
	`prompt_tokens` integer DEFAULT 0 NOT NULL,
	`completion_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL
);
