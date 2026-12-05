import 'dotenv/config';
import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const EnvSchema = z.object({
  DATABASE_URL: z.string().default('file:./data/job-radar.db'),
  DATABASE_AUTH_TOKEN: optionalString,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: z.string().default('gpt-4.1-mini'),
  MAX_LLM_JOBS: z.coerce.number().int().min(0).default(30),
  LLM_BUDGET_USD: z.coerce.number().min(0).default(5),

  TELEGRAM_BOT_TOKEN: optionalString,
  TELEGRAM_CHAT_ID: optionalString,
  NOTIFY_MIN_SCORE: z.coerce.number().min(0).max(100).default(75),
  MAX_NOTIFICATIONS: z.coerce.number().int().min(0).default(10),

  GMAIL_CREDENTIALS_PATH: z.string().default('./credentials/gmail-client.json'),
  GMAIL_TOKEN_PATH: z.string().default('./credentials/gmail-token.json'),
});

export type Env = z.infer<typeof EnvSchema>;

export const env: Env = EnvSchema.parse(process.env);
