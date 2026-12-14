

import { createMessageHandler } from './messageHandler.js';
import { rl, ask, R, B, C, G, Y, Rd } from './terminal.js';
import { delay } from './helpers.js';
import { setupChannelAutomation } from '../system/channelAutomation.js';
import { setupChannelFollow } from '../system/channelFollow.js';
import { handleWelcomeGoodbye } from '../whatsapp/welcome.js';
import goodbyeCommand from '../commands/goodbye.js';
import { handleAutokick } from '../whatsapp/autokick.js';
import { handleAntipromote } from '../whatsapp/antipromote.js';
import { handleAntidemote } from '../whatsapp/antidemote.js';
import { restoreAutoActions } from '../whatsapp/automute.js';
import { restoreGroupLocks } from '../whatsapp/grouplock.js';

import { fetchLatestBaileysVersion, DisconnectReason } from '@whiskeysockets/baileys';


import { stormWrap } from './stormStyle.js';
import { createWhatsAppSocket } from './whatsappEngine.js';
import { startWorkerTaskRunner } from './workerTaskRunner.js';


function toSmallCaps(t) {
  const m = { a:'ᴀ', b:'ʙ', c:'ᴄ', d:'ᴅ', e:'ᴇ', f:'ғ', g:'ɢ', h:'ʜ', i:'ɪ', j:'ᴊ', k:'ᴋ', l:'ʟ', m:'ᴍ', n:'ɴ', o:'ᴏ', p:'ᴘ', q:'ǫ', r:'ʀ', s:'s', t:'ᴛ', u:'ᴜ', v:'ᴠ', w:'ᴡ', x:'x', y:'ʏ', z:'ᴢ' };
  return String(t).toLowerCase().split('').map(c => m[c] || c).join('');
}

export function createWhatsAppConnection({ startAllSubBots }) {
  let mainRetries = 0;
  let mainReconnectTimer = null;
  let mainSocket = null;
  let mainSocketStarting = false;

  async function startWhatsApp() {
    if (mainSocketStarting || mainSocket) {
      console.log(toSmallCaps('[main whatsapp] duplicate start skipped'));
      return;
    }

    console.log(
      C + B +
      '\n █ ' + toSmallCaps('storm cyber md - whatsapp bot') + ' █\n' +
      R
    );

    let sock;
    let state;

    mainSocketStarting = true;

    try {
      const { version } = await fetchLatestBaileysVersion();

      const created = await createWhatsAppSocket({
        sessionDir: './src/database/session',
        version,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        socketOptions: {
          printQRInTerminal: false,
          syncFullHistory: false,
          markOnlineOnConnect: false,
          connectTimeoutMs: 60000,
          keepAliveIntervalMs: 15000,
          defaultQueryTimeoutMs: 60000
        }
      });

      sock = created.sock;
      state = created.state;
      mainSocket = sock;

    } finally {
      mainSocketStarting = false;
    }

    stormWrap(sock);

    // WEBSOCKET DIAGNOSTICS
    sock.ws.on('open', () => {
      console.log(toSmallCaps('[storm diagnostic] websocket open'));
    });

    sock.ws.on('close', (code, reason) => {
      console.log(toSmallCaps('[storm diagnostic] websocket closed'), {
        code,
        reason: reason?.toString()
      });
    });

    sock.ws.on('error', (error) => {
      console.log(toSmallCaps('[storm diagnostic] websocket error'), error.message);
    });



    // MAIN CONNECTION DIAGNOSTICS
    sock.ev.on(
      'connection.update',
      ({ connection, lastDisconnect }) => {
        if (connection === 'close') {
          const error = lastDisconnect?.error;

          console.log(
            toSmallCaps('[main pair close diagnostic]'),
            {
              statusCode: error?.output?.statusCode,
              dataReason: error?.data?.reason,
              dataLocation: error?.data?.location,
              payloadError: error?.output?.payload?.error,
              payloadMessage: error?.output?.payload?.message,
              errorName: error?.name,
              message: error?.message,
              stack: error?.stack
            }
          );
        }
      }
    );

    // CONNECTION STATUS
    sock.ev.on('connection.update', (update) => {
      if (mainSocket !== sock) return;

      if (update.connection === 'open') {
        mainRetries = 0;

        if (mainReconnectTimer) {
          clearTimeout(mainReconnectTimer);
          mainReconnectTimer = null;
        }

        console.log(
          G + B +
          '\n✅ ' + toSmallCaps('whatsapp bot connected!') + '\n' +
          R
        );

        console.log(
          toSmallCaps('[main bot account]'),
          sock.user?.id
        );

        void setupChannelFollow(sock);
      void setupChannelAutomation(sock);

        try {
          rl.close();
        } catch (error) {
          console.log(toSmallCaps('readline close error:'), error.message);
        }

        try {
          const botId = sock.user.id.split(':')[0];

          restoreAutoActions(sock, botId);

          restoreGroupLocks(sock, botId).catch(error => {
            console.log(
              toSmallCaps('main restoregrouplocks error:'),
              error.message
            );
          });
        } catch (error) {
          console.log(
            toSmallCaps('main restoreautoactions error:'),
            error.message
          );
        }
      }

      if (update.connection === 'close') {
        mainSocket = null;

        const statusCode =
          update.lastDisconnect?.error?.output?.statusCode;

        const isLoggedOut =
          statusCode === DisconnectReason.loggedOut ||
          statusCode === 401;

        console.log(
          Rd +
          `${toSmallCaps('whatsapp closed code:')}${statusCode} ${toSmallCaps('loggedout:')}${isLoggedOut} ${toSmallCaps('retries:')}${mainRetries}` +
          R
        );

        if (isLoggedOut) {
          console.log(
            Rd +
            toSmallCaps('main session logged out. re-pair the main bot.') +
            R
          );

          return;
        }

        mainRetries++;

        if (mainRetries > 20) {
          console.log(
            Rd +
            toSmallCaps('maximum retries reached. restart manually.') +
            R
          );

          return;
        }

        const backoff = Math.min(
          3000 * mainRetries,
          30000
        );

        console.log(
          Y +
          `${toSmallCaps('restarting in ')}${backoff / 1000}${toSmallCaps('s...')}` +
          R
        );

        if (mainReconnectTimer) {
          clearTimeout(mainReconnectTimer);
        }

        mainReconnectTimer = setTimeout(
          startWhatsApp,
          backoff
        );
      }
    });

    // RESTORE SUBBOTS AND START CENTRAL WORKER
    if (!global.__stormSubbotWorkerStartup) {
      global.__stormSubbotWorkerStartup = (async () => {
        await delay(3000);

        await startAllSubBots();

        let ready = false;

        while (!ready) {
          ready = await startWorkerTaskRunner();

          if (!ready) {
            console.log(
              toSmallCaps('[worker task] central api not ready. retrying in 15 seconds.')
            );

            await delay(15000);
          }
        }
      })().catch(error => {
        global.__stormSubbotWorkerStartup = null;

        console.error(
          toSmallCaps('[worker task] sub-bot restoration or worker startup failed:'),
          error.message
        );
      });
    }

    // ==========================================
    // MAIN BOT PAIRING
    // ==========================================

    if (!state.creds.registered) {

      // OVERSIZED STORM CLI TITLE
      const stormLetters = [
        ['01110', '10001', '10000', '01110', '00001', '10001', '01110'],
        ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
        ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
        ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
        ['10001', '11011', '10101', '10101', '10001', '10001', '10001']
      ];

      const stormRows = Array.from(
        { length: 7 },
        (_, i) => stormLetters.map(letter => letter[i]).join('  ')
      ).map(line => line.replace(/1/g, '██').replace(/0/g, '  '));

      console.log(
        G + B +
        stormRows.flatMap(line => [line, line]).join('\n') +
        R +
        '\n' +
        G + B + toSmallCaps('fast') +
        C + ' - ' +
        Y + toSmallCaps('reliable') +
        Rd + ' - ' +
        C + toSmallCaps('secure') +
        R +
        '\n' +
        C + toSmallCaps('pair cli - termux client') +
        R + '\n'
      );

      let number = (
        process.env.MAIN_NUMBER || process.env.OWNER_NUMBER || ''
      ).replace(/[^0-9]/g, '');

      if (!number) {
        if (process.stdin.isTTY) {
          number = await ask(
            C + B +
            toSmallCaps('enter your whatsapp number (country code, no "+", no spaces): ') +
            R
          );

          number = number.replace(/[^0-9]/g, '');
        } else {
          console.log(
            Y + toSmallCaps('set main_number in your hosting environment, then restart.') + R
          );

          await delay(10000);

          return;
        }
      }

      if (number) {
        console.log(
          Y + '\n' + toSmallCaps('requesting your pairing code...') + R
        );

        try {
          await delay(3000);

          console.log(
            C + toSmallCaps('preparing your pairing code...') + R
          );

          const code = await sock.requestPairingCode(number);

          console.log(
            G + B +
            '\n' + toSmallCaps('pairing code generated') + '\n' +
            R +
            C + toSmallCaps('number : ') + number + '\n' +
            G + toSmallCaps('code   : ') + code +
            R
          );

        } catch (error) {
          console.log(
            Rd + toSmallCaps('pairing error: ') + error.message + R
          );
        }
      }
    }

    // WHATSAPP MESSAGE HANDLER
    console.log(
      C +
      `${toSmallCaps('loaded ')}${global.commands.size} ${toSmallCaps('whatsapp commands')}` +
      R
    );

    const mainMessageHandler = createMessageHandler(
      sock,
      false
    );

    sock.ev.on(
      'messages.upsert',
      async (event) => {
        try {
          await mainMessageHandler(event);
        } catch (error) {
          console.log(
            toSmallCaps('main message handler error:'),
            error.message
          );
        }
      }
    );

    // GROUP PARTICIPANT UPDATES
    sock.ev.on(
      'group-participants.update',
      async (anu) => {
        try {
          const botId = sock.user?.id?.split(':')[0];

          if (!botId) return;

          await goodbyeCommand.handleGoodbye(sock, anu);
          await handleWelcomeGoodbye(sock, anu, botId);
          await handleAutokick(sock, anu, botId);
          await handleAntipromote(sock, anu, botId);
          await handleAntidemote(sock, anu, botId);

        } catch (error) {
          console.log(
            toSmallCaps('group update error:'),
            error.message
          );
        }
      }
    );
  }

  return { startWhatsApp };
}

