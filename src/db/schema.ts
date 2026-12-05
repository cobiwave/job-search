import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Cada etapa del pipeline procesa los jobs en su estado de entrada, así nada se pierde si una
 * corrida se corta o si llega al tope de MAX_LLM_JOBS:
 *   new --(reglas)--> rejected | queued --(LLM)--> scored --(Telegram)--> notified
 */
export const JOB_STATUSES = ['new', 'rejected', 'queued', 'scored', 'notified'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const USER_STATUSES = ['applied', 'discarded', 'saved'] as const;

const now = sql`(unixepoch() * 1000)`;

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    source: text('source').notNull(),
    company: text('company').notNull(),
    companyCountry: text('company_country'),
    title: text('title').notNull(),
    location: text('location').notNull().default(''),
    remote: text('remote', { enum: ['remote', 'hybrid', 'onsite', 'unknown'] }).notNull(),
    url: text('url').notNull(),
    urlNormalized: text('url_normalized').notNull().unique(),
    companyTitleKey: text('company_title_key').notNull(),
    description: text('description').notNull().default(''),
    postedAt: integer('posted_at', { mode: 'timestamp_ms' }),
    firstSeenAt: integer('first_seen_at', { mode: 'timestamp_ms' }).notNull().default(now),

    // Pipeline
    status: text('status', { enum: JOB_STATUSES }).notNull().default('new'),
    // Reglas (paso 3). Se recalculan con `scan --rerun-rules`.
    ruleScore: integer('rule_score'),
    passedRules: integer('passed_rules', { mode: 'boolean' }),
    /** Puntos sumados/restados, p. ej. `+2 senior: "Senior" (title)`. */
    ruleReasons: text('rule_reasons', { mode: 'json' }).$type<string[]>(),
    /** Id de la regla que lo descartó (title_mismatch, us_only, below_threshold, ...). */
    discardRule: text('discard_rule'),
    /** Texto legible del descarte, con lo que matcheó. */
    discardReason: text('discard_reason'),
    rulesEvaluatedAt: integer('rules_evaluated_at', { mode: 'timestamp_ms' }),

    // Futuro dashboard
    userStatus: text('user_status', { enum: USER_STATUSES }),
  },
  (t) => [
    index('jobs_company_title_idx').on(t.companyTitleKey),
    index('jobs_status_idx').on(t.status),
    index('jobs_first_seen_idx').on(t.firstSeenAt),
  ],
);

export const llmScores = sqliteTable(
  'llm_scores',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id),
    model: text('model').notNull(),
    score: integer('score').notNull(),
    finalScore: integer('final_score').notNull(),
    eligibleFromArgentina: integer('eligible_from_argentina', { mode: 'boolean' }),
    employmentType: text('employment_type').notNull(),
    timezoneFit: text('timezone_fit').notNull(),
    seniority: text('seniority').notNull(),
    pros: text('pros', { mode: 'json' }).$type<string[]>().notNull(),
    cons: text('cons', { mode: 'json' }).$type<string[]>().notNull(),
    summary: text('summary').notNull(),
    promptTokens: integer('prompt_tokens').notNull(),
    completionTokens: integer('completion_tokens').notNull(),
    costUsd: real('cost_usd').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().default(now),
  },
  (t) => [index('llm_scores_job_idx').on(t.jobId)],
);

export const notifications = sqliteTable('notifications', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: text('job_id')
    .notNull()
    .unique()
    .references(() => jobs.id),
  sentAt: integer('sent_at', { mode: 'timestamp_ms' }).notNull().default(now),
  telegramMessageId: integer('telegram_message_id'),
});

export interface SourceRunStats {
  fetched: number;
  new: number;
  errors: string[];
  durationMs: number;
}

export const runs = sqliteTable('runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
  finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
  dryRun: integer('dry_run', { mode: 'boolean' }).notNull(),
  sources: text('sources', { mode: 'json' }).$type<Record<string, SourceRunStats>>(),
  newJobs: integer('new_jobs').notNull().default(0),
  passedRules: integer('passed_rules').notNull().default(0),
  llmScored: integer('llm_scored').notNull().default(0),
  notified: integer('notified').notNull().default(0),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
});

export const gmailProcessed = sqliteTable('gmail_processed', {
  messageId: text('message_id').primaryKey(),
  sender: text('sender').notNull(),
  jobsFound: integer('jobs_found').notNull().default(0),
  processedAt: integer('processed_at', { mode: 'timestamp_ms' }).notNull().default(now),
});

export type JobRow = typeof jobs.$inferSelect;
export type NewJobRow = typeof jobs.$inferInsert;
