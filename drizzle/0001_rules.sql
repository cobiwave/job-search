ALTER TABLE `jobs` ADD `passed_rules` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `discard_rule` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `rules_evaluated_at` integer;