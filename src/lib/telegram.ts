/**
 * Cliente mínimo de la Bot API de Telegram con fetch: no hace falta una dependencia.
 * El token nunca se loguea (va en la URL, así que tampoco se incluye la URL en los errores).
 */

const API = 'https://api.telegram.org';
const TIMEOUT_MS = 20_000;

export class TelegramError extends Error {
  constructor(
    message: string,
    readonly errorCode: number | null,
    readonly retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = 'TelegramError';
  }
}

/**
 * Errores que no se arreglan reintentando: token inválido (401), bot bloqueado (403)
 * o chat inexistente (400 "chat not found"). Con estos se frena el envío de la corrida.
 */
export function isFatalTelegramError(err: unknown): boolean {
  if (!(err instanceof TelegramError)) return false;
  if (err.errorCode === 401 || err.errorCode === 403 || err.errorCode === 404) return true;
  return err.errorCode === 400 && /chat not found|chat_id is empty/i.test(err.message);
}

interface ApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

async function call<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // El mensaje de fetch no incluye la URL, pero por las dudas no lo propagamos crudo.
    const reason = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'error de red';
    throw new TelegramError(`Telegram ${method}: ${reason}`, null);
  }
  let data: ApiResponse<T>;
  try {
    data = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new TelegramError(`Telegram ${method}: respuesta inválida (HTTP ${res.status})`, res.status);
  }
  if (!data.ok || data.result === undefined) {
    throw new TelegramError(
      `Telegram ${method}: ${data.description ?? `HTTP ${res.status}`}`,
      data.error_code ?? res.status,
      data.parameters?.retry_after ?? null,
    );
  }
  return data.result;
}

export interface TelegramUser {
  id: number;
  username?: string;
  first_name: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: { chat: TelegramChat; text?: string; date: number };
  my_chat_member?: { chat: TelegramChat };
  channel_post?: { chat: TelegramChat };
}

export const getMe = (token: string) => call<TelegramUser>(token, 'getMe');
export const getUpdates = (token: string) => call<TelegramUpdate[]>(token, 'getUpdates', { timeout: 0 });

/** Envía un mensaje HTML. Devuelve el message_id. */
export type SendFn = (html: string) => Promise<{ messageId: number }>;

/**
 * Crea un `SendFn` atado a un chat. Si Telegram responde 429, espera `retry_after` y reintenta
 * una vez (el límite es ~1 mensaje por segundo por chat).
 */
export function createTelegramSend(token: string, chatId: string): SendFn {
  return async (html) => {
    const body = {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    };
    try {
      const msg = await call<{ message_id: number }>(token, 'sendMessage', body);
      return { messageId: msg.message_id };
    } catch (err) {
      if (err instanceof TelegramError && err.errorCode === 429 && err.retryAfterSec !== null) {
        await new Promise((r) => setTimeout(r, (err.retryAfterSec! + 1) * 1000));
        const msg = await call<{ message_id: number }>(token, 'sendMessage', body);
        return { messageId: msg.message_id };
      }
      throw err;
    }
  };
}
