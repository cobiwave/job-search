import { env } from '../config/env.js';
import { createTelegramSend, type SendFn } from '../lib/telegram.js';

/** Arma el `SendFn` desde .env, o devuelve por qué Telegram no está configurado. */
export function telegramFromEnv(): { send: SendFn | null; reason: string | null } {
  if (!env.TELEGRAM_BOT_TOKEN) return { send: null, reason: 'falta TELEGRAM_BOT_TOKEN en .env' };
  if (!env.TELEGRAM_CHAT_ID) {
    return { send: null, reason: 'falta TELEGRAM_CHAT_ID en .env (ver npm run telegram:setup)' };
  }
  return { send: createTelegramSend(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID), reason: null };
}
