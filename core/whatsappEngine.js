import fs from 'fs';
import pino from 'pino';

import makeWASocket, {
  useMultiFileAuthState,
  makeCacheableSignalKeyStore
} from '@whiskeysockets/baileys';

import { attachVvStore } from '../utils/vv-store.js';

/**
 * Shared Baileys socket creation engine.
 * Each WhatsApp account must supply its own session directory.
 */
export async function createWhatsAppSocket({
  sessionDir,
  version,
  browser,
  socketOptions = {}
}) {
  if (!sessionDir) {
    throw new Error('WhatsApp session directory is required');
  }

  if (!version) {
    throw new Error('Baileys version is required');
  }

  if (!browser) {
    throw new Error('WhatsApp browser configuration is required');
  }

  fs.mkdirSync(sessionDir, { recursive: true });

  const { state, saveCreds } =
    await useMultiFileAuthState(sessionDir);

  const logger = pino({ level: 'warn' });

  const sock = makeWASocket({
    ...socketOptions,

    version,
    logger,
    browser,

    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(
        state.keys,
        logger
      )
    }
  });


  attachVvStore(sock);

  sock.ev.on('creds.update', saveCreds);

  return {
    sock,
    state,
    saveCreds
  };
}
