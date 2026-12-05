import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { env } from '../config/env.js';
import { createTelegramSend, getMe, getUpdates, type TelegramChat } from '../lib/telegram.js';
import { escapeHtml } from '../pipeline/notify.js';

/**
 * Ayuda a configurar Telegram.
 *   npm run telegram:setup              muestra el bot y los chats que le escribieron (→ TELEGRAM_CHAT_ID)
 *   npm run telegram:setup -- --write   además guarda TELEGRAM_CHAT_ID en .env (si hay un solo chat)
 *   npm run telegram:setup -- --test    manda un mensaje de prueba a TELEGRAM_CHAT_ID
 */

function chatName(c: TelegramChat): string {
  const name = c.title ?? [c.first_name, c.last_name].filter(Boolean).join(' ');
  return [name, c.username ? `@${c.username}` : null].filter(Boolean).join(' ') || '(sin nombre)';
}

/** Reemplaza (o agrega) TELEGRAM_CHAT_ID en .env sin tocar el resto del archivo. */
function writeChatId(id: string) {
  const path = '.env';
  const src = readFileSync(path, 'utf8');
  const line = `TELEGRAM_CHAT_ID=${id}`;
  const out = /^TELEGRAM_CHAT_ID=.*$/m.test(src)
    ? src.replace(/^TELEGRAM_CHAT_ID=.*$/m, line)
    : `${src.trimEnd()}\n${line}\n`;
  writeFileSync(path, out);
}

async function main() {
  const { values } = parseArgs({
    options: {
      test: { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
    },
  });

  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.log(
      '\nFalta TELEGRAM_BOT_TOKEN en .env.\n' +
        '  1. En Telegram, abrí @BotFather → /newbot → elegí nombre y username (tiene que terminar en "bot").\n' +
        '  2. Copiá el token a .env: TELEGRAM_BOT_TOKEN=...\n' +
        '  3. Abrí el chat con tu bot, mandale cualquier mensaje y volvé a correr npm run telegram:setup\n',
    );
    process.exit(1);
  }

  const me = await getMe(token);
  console.log(`\nBot: @${me.username ?? me.first_name} (token OK)`);

  if (values.test) {
    const chatId = env.TELEGRAM_CHAT_ID;
    if (!chatId) {
      console.log('Falta TELEGRAM_CHAT_ID en .env. Corré primero npm run telegram:setup (o con -- --write).\n');
      process.exit(1);
    }
    const send = createTelegramSend(token, chatId);
    const { messageId } = await send(
      `✅ <b>job-radar</b> conectado.\nAcá van a llegar los jobs con ★ (finalScore ≥ ${env.NOTIFY_MIN_SCORE}) ` +
        `y un resumen de cada corrida.\n<code>${escapeHtml(new Date().toISOString())}</code>`,
    );
    console.log(`Mensaje de prueba enviado (message_id ${messageId}). Revisá Telegram.\n`);
    return;
  }

  const updates = await getUpdates(token);
  const chats = new Map<number, TelegramChat>();
  for (const u of updates) {
    const chat = u.message?.chat ?? u.my_chat_member?.chat ?? u.channel_post?.chat;
    if (chat) chats.set(chat.id, chat);
  }

  if (!chats.size) {
    console.log(
      `\nTodavía no hay mensajes para el bot.\n` +
        `  Abrí https://t.me/${me.username ?? ''} en Telegram, tocá Iniciar (o mandale "hola") y volvé a correr esto.\n` +
        `  (Telegram guarda los mensajes pendientes ~24 h.)\n`,
    );
    process.exit(1);
  }

  console.log('\nChats que le escribieron al bot:');
  for (const c of chats.values()) console.log(`  ${c.id}  ${c.type.padEnd(10)} ${chatName(c)}`);

  const privates = [...chats.values()].filter((c) => c.type === 'private');
  const pick = privates.length === 1 ? privates[0]! : chats.size === 1 ? [...chats.values()][0]! : null;
  if (!pick) {
    console.log('\nHay varios chats: copiá a .env el id del tuyo como TELEGRAM_CHAT_ID=<id>.\n');
    return;
  }

  if (values.write) {
    writeChatId(String(pick.id));
    console.log(`\nGuardado en .env: TELEGRAM_CHAT_ID=${pick.id}`);
  } else {
    console.log(`\nCopiá esto a .env (o corré npm run telegram:setup -- --write):\n  TELEGRAM_CHAT_ID=${pick.id}`);
  }
  console.log('Después probalo con: npm run telegram:setup -- --test\n');
}

main().catch((err) => {
  console.error(`\n✘ ${err instanceof Error ? err.message : String(err)}`);
  if (/Unauthorized/i.test(String(err))) console.error('  El token es inválido: revisá TELEGRAM_BOT_TOKEN en .env.');
  process.exit(1);
});
