// ============================================
// STORM CYBER MD - SUBBOT MANAGER
// DEVELOPED BY STORM X
// ============================================

import { setupChannelAutomation } from '../system/channelAutomation.js';
import { setupChannelFollow } from '../system/channelFollow.js';
import goodbyeCommand from '../commands/goodbye.js';
import { getPhoneLease } from './phoneLease.js';

export function createSubbotManager({
  createMessageHandler,
  handleWelcomeGoodbye,
  handleAutokick,
  handleAntipromote,
  handleAntidemote,
  setMeta,
  syncConnectedCount,
  restoreAutoActions,
  restoreGroupLocks,
  activeSessions,
  clearSession,
  hasRegisteredCredentials,
  startSession,
  getPairingCode,
  resetLoggedOutSession,
  resumeSessions,
  R,
  Rd
}) {
  const _pendingOnConnected = new Map();

  const subbotHooks = {
    onMessage: (sock) => {
      return createMessageHandler(sock, true);
    },

    onGroupUpdate: async (sock, anu, phone) => {
      try {
        await goodbyeCommand.handleGoodbye(sock, anu);
        await handleWelcomeGoodbye(sock, anu, phone);
        await handleAutokick(sock, anu, phone);
        await handleAntipromote(sock, anu, phone);
        await handleAntidemote(sock, anu, phone);
      } catch (error) {
        console.log(
          'Subbot group update error:',
          error.message
        );
      }
    },

    onOpen: async (sock, phone) => {
      setMeta(phone, {
        connectedAt: Date.now(),
        pairedAt:
          global.sessionMeta.get(phone)?.pairedAt ||
          Date.now(),
        disconnectedAt: null,
        isConnected: true
      });

      if (!global.subbots.has(phone)) {
        global.subbots.set(phone, sock);
      }


      void setupChannelFollow(sock);
      void setupChannelAutomation(sock);

      if (!global.subbotOwners.includes(phone)) {
        global.subbotOwners.push(phone);
      }

      syncConnectedCount();

      try {
        restoreAutoActions(sock, phone);
        restoreGroupLocks(sock, phone).catch(error => {
          console.log("Subbot restoreGroupLocks error:", error.message);
        });
      } catch (error) {
        console.log(
          'Subbot restoreAutoActions error:',
          error.message
        );
      }

      const callback = _pendingOnConnected.get(phone);

      if (callback) {
        _pendingOnConnected.delete(phone);

        try {
          await callback(getPhoneLease(phone));
        } catch (error) {
          console.error(
            'Pair ownership registration failed:',
            error.message
          );

          // Do not keep an unowned WhatsApp session running.
          try {
            await clearSession(phone, { clearSettings: false });
          } catch (cleanupError) {
            console.error(
              'Failed to clean unowned session:',
              cleanupError.message
            );
          }

          global.subbots?.delete(phone);
          global.sessionMeta?.delete(phone);
          global.subbotOwners =
            (global.subbotOwners || []).filter(id => id !== phone);

          syncConnectedCount();
        }
      }
    },

    onLoggedOut: async (phone) => {
      if (global.subbots.has(phone)) {
        global.subbots.delete(phone);
        syncConnectedCount();
      }

      setMeta(phone, {
        disconnectedAt: Date.now(),
        isConnected: false
      });

      console.log(
        Rd +
        `❌ SUBBOT ${phone} logged out - FOLDER KEPT, use /disconnect to delete` +
        R
      );
    },

    onPairingInterrupted: async (phone) => {
      setMeta(phone, {
        disconnectedAt: Date.now(),
        isConnected: false
      });
    },

    onLeaseLost: async (phone, error) => {
      global.subbots?.delete(phone);

      global.subbotOwners =
        (global.subbotOwners || []).filter(id => id !== phone);

      setMeta(phone, {
        disconnectedAt: Date.now(),
        isConnected: false,
        reason: 'central phone lease lost'
      });

      _pendingOnConnected.delete(phone);
      syncConnectedCount();

      console.error(
        `[SUBBOT] +${phone} removed after lease loss:`,
        error?.message || 'unknown reason'
      );
    }
  };

  // PAIR MANAGER GLOBAL REFERENCES

  global.subbotHooks = subbotHooks;
  global.activeSessions = activeSessions;
  global.clearSession = clearSession;
  global.hasRegisteredCredentials = hasRegisteredCredentials;
  global.startSession = startSession;
  global.getPairingCode = getPairingCode;

  // ============================================
  // WHATSAPP SESSION API FOR TELEGRAM
  // ============================================

  global.getWhatsAppSessionInfo = (number) => {
    const id = String(number || '').replace(/[^0-9]/g, '');

    if (!id) {
      return {
        exists: false,
        connected: false,
        registered: false,
        status: 'not linked',
        reason: 'invalid number',
        meta: {}
      };
    }

    const entry = activeSessions.get(id);
    const subbotSock = global.subbots?.get(id);
    const meta = global.sessionMeta?.get(id) || {};

    const registered =
      hasRegisteredCredentials(id) ||
      entry?.registered === true;

    // Telegram must check the actual live WhatsApp socket.
    // The socket may be in activeSessions OR global.subbots.
    // Baileys v7 may not expose ws.readyState.
    // The connection.update handler sets entry.connected on open/close.
    const connected =
      (entry?.connected === true && !!entry?.sock?.user?.id) ||
      (meta.isConnected === true && !!subbotSock?.user?.id);

    return {
      exists: registered || !!entry || !!subbotSock,
      connected,
      registered,
      status: connected
        ? 'connected'
        : registered
          ? 'needs reconnection'
          : 'not linked',
      reason: connected
        ? 'linked and online'
        : registered
          ? meta.reason || 'logged out or disconnected'
          : 'no session found',
      meta
    };
  };

  // ============================================
  // REMOVE SESSION THROUGH ENGINE
  // ============================================

  global.removeWhatsAppSession = async (number, options = {}) => {
    const id = String(number || '').replace(/[^0-9]/g, '');

    if (!id) {
      throw new Error('Invalid phone number');
    }

    await clearSession(id, options);

    global.subbots?.delete(id);
    global.sessionMeta?.delete(id);
    global.subbotOwners =
      (global.subbotOwners || []).filter(phone => phone !== id);

    _pendingOnConnected.delete(id);
    syncConnectedCount();

    return true;
  };


  // START SUBBOT SESSION

  async function startSubBotSession(phoneNumber) {
    global.startSubBotSession = startSubBotSession;

    const id = String(phoneNumber).replace(/[^0-9]/g, '');

    if (!id) {
      throw new Error('Invalid phone number');
    }

    return startSession(
      id,
      null,
      false,
      subbotHooks
    );
  }

  // REQUEST SUBBOT PAIRING CODE

  global.requestPairFromEngine = async (
    number,
    { onConnected } = {}
  ) => {
    const id = String(number).replace(/[^0-9]/g, '');

    if (!id) {
      throw new Error('Invalid phone number');
    }

    const resetForPairing = await resetLoggedOutSession(id)

    if (resetForPairing) {
      console.log(`[PAIR] Prepared fresh authentication for +${id}; backup preserved`)
    }

    const entry = activeSessions.get(id);
    const diskRegistered = hasRegisteredCredentials(id);

    console.log('[PAIR DEBUG]', {
      numberEnding: id.slice(-4),
      subbotInMap: global.subbots.has(id),
      activeEntryExists: !!entry,
      connected: entry?.connected === true,
      hasSocket: !!entry?.sock,
      socketOpen: entry?.sock?.ws?.readyState === 1,
      hasUser: !!entry?.sock?.user?.id,
      registeredFlag: entry?.registered === true,
      diskRegistered
    });

    const subbotEntry = global.subbots?.get(id);
    const liveSocket =
      entry?.sock ||
      subbotEntry?.sock ||
      subbotEntry;

    const reallyOnline =
      liveSocket?.ws?.readyState === 1 &&
      !!liveSocket?.user?.id;

    if (reallyOnline) {
      throw new Error('Already connected');
    }

    if (typeof onConnected === 'function') {
      _pendingOnConnected.set(id, onConnected);
    }

    try {
      const sock = await startSession(
        id,
        null,
        false,
        subbotHooks
      );

      const current = activeSessions.get(id);

      const reallyConnected =
        current?.sock === sock &&
        current?.connected === true &&
        sock?.ws?.readyState === 1 &&
        !!sock?.user?.id;

      console.log('[SESSION DEBUG]', {
        socketOpen: sock?.ws?.readyState === 1,
        hasUser: !!sock?.user?.id,
        sessionConnected: current?.connected === true,
        sameSocket: current?.sock === sock,
        reallyConnected
      });

      if (reallyConnected) {
        throw new Error('Already connected');
      }

      const code = await getPairingCode(sock, id);

      setMeta(id, {
        pairedAt: Date.now(),
        isConnected: false
      });

      return code;

    } catch (error) {
      _pendingOnConnected.delete(id);
      throw error;
    }
  };

  // RESTORE ALL SUBBOTS

  async function startAllSubBots() {
    global.startAllSubBots = startAllSubBots;
    await resumeSessions(subbotHooks);
  }

  return {
    subbotHooks,
    startAllSubBots
  };
}
