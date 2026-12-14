import fs from 'fs'
import path from 'path'
import {
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} from '@whiskeysockets/baileys'
import { createWhatsAppSocket } from '../core/whatsappEngine.js'
import { stormWrap } from '../core/stormStyle.js'
import {
  ensurePhoneLease,
  getPhoneLease,
  releasePhoneLease
} from '../core/phoneLease.js'
import { updatePhoneState } from '../ServerAPI/store.js'

const SESSIONS_ROOT = path.join(process.cwd(), 'sessions')
if (!fs.existsSync(SESSIONS_ROOT)) fs.mkdirSync(SESSIONS_ROOT, { recursive: true })

export const activeSessions = new Map()
const _sessionStarts = new Map()

async function updateCentralPhoneState(phone, state, lease = getPhoneLease(phone)) {
  if (!lease?.token || !lease?.serverId) return false;

  try {
    return await updatePhoneState(
      phone,
      lease.serverId,
      lease.token,
      state
    );
  } catch (error) {
    console.error(`[CENTRAL] Could not update +${phone} to ${state}:`, error.message);
    return false;
  }
}


// Reset authentication ONLY after a confirmed WhatsApp logout.
// The old session folder is backed up before a fresh one is created.
export async function resetLoggedOutSession(phone) {
  phone = cleanPhone(phone)

  if (!phone) throw new Error('Invalid phone number')

  const sessionDir = path.join(SESSIONS_ROOT, phone)
  const marker = path.join(sessionDir, '.storm-logged-out.json')

  if (!fs.existsSync(marker)) return false

  const entry = activeSessions.get(phone)

  // Do not reset a session that has already connected again.
  if (entry?.connected === true && entry?.sock?.user?.id) {
    try { fs.rmSync(marker, { force: true }) } catch {}
    return false
  }

  if (entry?.reconnectTimer) clearTimeout(entry.reconnectTimer)

  try {
    entry?.sock?.end?.()
  } catch {}

  // Keep the backup OUTSIDE sessions/ so it is not loaded as a subbot.
  const backupRoot = path.join(process.cwd(), 'session-backups')
  const backupDir = path.join(
    backupRoot,
    `${phone}-${Date.now()}`
  )

  fs.mkdirSync(backupRoot, { recursive: true })

  // Backup must succeed before the old folder can be replaced.
  if (fs.existsSync(sessionDir)) {
    fs.cpSync(sessionDir, backupDir, {
      recursive: true,
      errorOnExist: true
    })
  } else {
    throw new Error('Session folder is missing; refusing to reset')
  }

  fs.rmSync(sessionDir, { recursive: true, force: true })
  fs.mkdirSync(sessionDir, { recursive: true })

  activeSessions.delete(phone)
  _sessionStarts.delete(phone)

  console.log(
    `[${phone}] Confirmed logout: old session backed up to ${backupDir}`
  )

  return true
}


let _baileysVersion = null
async function getBaileysVersion() {
  if (_baileysVersion) return _baileysVersion
  try {
    const { version } = await fetchLatestBaileysVersion()
    _baileysVersion = version
    return version
  } catch {
    _baileysVersion = [2, 3000, 1023223821]
    return _baileysVersion
  }
}

const digits = (s) => String(s || '').replace(/[^0-9]/g, '')
export function cleanPhone(phone) {
  let n = digits(phone)
  if (n.startsWith('0')) n = n.slice(1)
  return n
}

// Blocks this phone from starting or reconnecting during permanent disconnect.
const permanentDisconnecting = new Set()

export function isPermanentDisconnecting(number) {
  return permanentDisconnecting.has(cleanPhone(number))
}

export function allowPermanentDisconnectSession(number) {
  permanentDisconnecting.delete(cleanPhone(number))
}

export async function stopSessionForPermanentDisconnect(number) {
  const phone = cleanPhone(number)

  if (!phone || phone.length < 8 || phone.length > 15) {
    throw new Error('Invalid phone number')
  }

  permanentDisconnecting.add(phone)

  const session = activeSessions.get(phone)

  if (session?.reconnectTimer) {
    clearTimeout(session.reconnectTimer)
  }

  if (session?.sock?._presenceInterval) {
    clearInterval(session.sock._presenceInterval)
  }

  if (session?.sock?._pairingExpiryTimer) {
    clearTimeout(session.sock._pairingExpiryTimer)
  }

  // Remove first, so the socket close event cannot schedule a reconnect.
  activeSessions.delete(phone)

  try {
    session?.sock?.end?.()
  } catch {}

  // Wait for any socket creation already in progress to finish or abort.
  const pending = _sessionStarts.get(phone)
  if (pending) {
    try {
      await pending
    } catch {}
  }

  // Final safety check.
  const remaining = activeSessions.get(phone)
  if (remaining?.reconnectTimer) clearTimeout(remaining.reconnectTimer)
  activeSessions.delete(phone)

  try {
    remaining?.sock?.end?.()
  } catch {}

  return true
}

export function hasRegisteredCredentials(phone) {
  try {
    const clean = cleanPhone(phone)
    const file = path.join(SESSIONS_ROOT, clean, 'creds.json')
    return JSON.parse(fs.readFileSync(file, 'utf8')).registered === true
  } catch { return false }
}

export function formatPairingCode(code) {
  const clean = String(code || '').replace(/[^a-z0-9]/gi, '').toUpperCase()
  return clean.match(/.{1,4}/g)?.join('-') || clean
}

export function getPairingCode(sock, phone, mode = 'normal') {
  return new Promise((resolve, reject) => {
    const clean = cleanPhone(phone)

    if (clean.length < 8 || clean.length > 15) {
      return reject(new Error('Invalid number — country code first, no leading 0, no +, no spaces. Example: 256772123456'))
    }

    const current = activeSessions.get(clean)
    const liveSocket = current?.sock

    if (liveSocket?.ws?.readyState === 1 && !!liveSocket?.user?.id) {
      return reject(new Error('Already connected'))
    }

    if (
      sock._pairingInProgress &&
      (
        sock._pairingRequestPending ||
        Number(sock._pairingCodeExpiresAt || 0) > Date.now()
      )
    ) {
      return reject(new Error('A pairing request or code is already active. Wait for it to expire before requesting another.'))
    }

    const TIMEOUT_MS = 25_000
    let settled = false
    let timer
    let requestTimer

    sock._pairingInProgress = true
    sock._pairingRequestPending = true
    sock._pairingCodeExpiresAt = 0

    const settle = (err, code) => {
      if (settled) return
      settled = true

      clearTimeout(timer)
      clearTimeout(requestTimer)
      sock._pairingRequestPending = false

      if (err) {
        sock._pairingInProgress = false
        sock._pairingCodeExpiresAt = 0
        reject(err)
        return
      }

      sock._pairingInProgress = true
      sock._pairingCodeExpiresAt = Date.now() + 5 * 60 * 1000

      clearTimeout(sock._pairingExpiryTimer)
      sock._pairingExpiryTimer = setTimeout(() => {
        sock._pairingInProgress = false
        sock._pairingRequestPending = false
        sock._pairingCodeExpiresAt = 0
        sock._pairingExpiryTimer = null
      }, 5 * 60 * 1000)

      sock._pairingExpiryTimer.unref?.()
      resolve(code)
    }

    timer = setTimeout(() => {
      settle(new Error('Timed out — code request failed. Request a new code.'))
    }, TIMEOUT_MS)

    requestTimer = setTimeout(() => {
      Promise.resolve(sock.requestPairingCode(clean))
        .then(code => {
          if (!code) {
            return settle(new Error('WhatsApp returned an empty code.'))
          }
          settle(null, formatPairingCode(code))
        })
        .catch(error => settle(error))
    }, 3000)
  })
}

// ONLY /disconnect calls this. Nothing else in this file deletes a folder by itself.
export async function clearSession(
  phone,
  {
    clearSettings = true,
    releaseLease = true,
    purgeSettings = false
  } = {}
) {
  phone = cleanPhone(phone)

  const session = activeSessions.get(phone)

  if (session) {
    if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
    if (session.sock?._presenceInterval) clearInterval(session.sock._presenceInterval)
    if (session.sock?._pairingExpiryTimer) clearTimeout(session.sock._pairingExpiryTimer)
  }

  // Remove the session first so its close event cannot schedule a reconnect.
  activeSessions.delete(phone)
  _sessionStarts.delete(phone)

  if (session) {
    try {
      session.sock?.end?.()
    } catch {}
  }

  const dir = path.join(SESSIONS_ROOT, phone)

  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (error) {
    throw new Error(`Could not remove session folder for +${phone}: ${error.message}`)
  }

  if (fs.existsSync(dir)) {
    throw new Error(`Session folder still exists for +${phone}`)
  }

  if (clearSettings) {
    const prefixes = [
      'ai_history', 'ai_settings', 'antibug', 'antidelete',
      'antigroupmention', 'antilink', 'antilink2', 'antilink2_warns',
      'automute', 'lang', 'mode', 'prefix', 'sudo', 'vip',
      'warns', 'warnlimit'
    ]

    const databaseDir = path.join(process.cwd(), 'database')
    const archiveRoot = path.join(
      databaseDir,
      'disconnected-settings',
      phone
    )

    if (purgeSettings) {
      // Permanent disconnect: remove only this phone's personal settings.
      for (const prefix of prefixes) {
        const filename = `${prefix}_${phone}.json`
        const source = path.join(databaseDir, filename)

        try {
          fs.rmSync(source, { force: true })
        } catch (error) {
          throw new Error(`Could not remove ${filename}: ${error.message}`)
        }

        if (fs.existsSync(source)) {
          throw new Error(`Settings file still exists: ${filename}`)
        }
      }

      try {
        fs.rmSync(archiveRoot, { recursive: true, force: true })
      } catch (error) {
        throw new Error(`Could not remove archived settings: ${error.message}`)
      }

      if (fs.existsSync(archiveRoot)) {
        throw new Error(`Archived settings still exist for +${phone}`)
      }

      console.log(`[SESSION] Personal settings permanently removed for +${phone}`)
    } else {
      // Normal disconnect: archive personal settings for possible restoration.
      const archiveDir = path.join(archiveRoot, String(Date.now()))
      let archivedAny = false

      for (const prefix of prefixes) {
        const filename = `${prefix}_${phone}.json`
        const source = path.join(databaseDir, filename)

        if (!fs.existsSync(source)) continue

        try {
          fs.mkdirSync(archiveDir, { recursive: true })
          fs.copyFileSync(source, path.join(archiveDir, filename))
          fs.unlinkSync(source)
          archivedAny = true
        } catch (error) {
          console.error(`[SESSION] Could not archive ${filename}:`, error.message)
        }
      }

      if (archivedAny) {
        console.log(`[SESSION] Settings reset for +${phone}; backup saved in database/disconnected-settings/`)
      }
    }

    try {
      const { clearConfigCache } = await import('../lib/context.js')
      clearConfigCache(`./database/prefix_${phone}.json`)
      clearConfigCache(`database/prefix_${phone}.json`)
      clearConfigCache(path.join(databaseDir, `prefix_${phone}.json`))
    } catch (error) {
      console.error('[SESSION] Prefix cache reset failed:', error.message)
    }
  }

  if (releaseLease) {
    await releasePhoneLease(phone)
  }

  return true
}

function attachHooks(sock, hooks = {}) {
  if (!sock || !hooks) return
  try {
    if (hooks.onMessage && !sock._stormHandlerAttached) {
      const handler = hooks.onMessage(sock)
      if (typeof handler === 'function') {
        sock._stormHandlerAttached = true
        sock.ev.on('messages.upsert', handler)
      }
    }
    if (hooks.onGroupUpdate && !sock._stormGroupAttached) {
      sock._stormGroupAttached = true
      sock.ev.on('group-participants.update', (anu) => hooks.onGroupUpdate(sock, anu, sock._sessionPhone))
    }
  } catch (e) { console.log('[pairManager] attachHooks err', e.message) }
}

export async function startSession(phone, tgChatId = null, forceNew = false, hooks = {}) {
  phone = cleanPhone(phone)

  if (!phone || phone.length < 8 || phone.length > 15) {
    throw new Error('Invalid phone number')
  }

  if (isPermanentDisconnecting(phone)) {
    throw new Error('This phone is being permanently disconnected')
  }

  await ensurePhoneLease(phone, {
    onLost: async (error) => {
      const current = activeSessions.get(phone)

      if (current?.reconnectTimer) {
        clearTimeout(current.reconnectTimer)
      }

      activeSessions.delete(phone)
      _sessionStarts.delete(phone)

      try {
        current?.sock?.end?.(error)
      } catch {}

      try {
        await hooks.onLeaseLost?.(phone, error)
      } catch (callbackError) {
        console.error(`[${phone}] Lease cleanup callback failed:`, callbackError.message)
      }

      console.error(`[${phone}] WhatsApp stopped because its central lease was lost`)
    }
  })

  if (isPermanentDisconnecting(phone)) {
    throw new Error('This phone is being permanently disconnected')
  }

  const existing = activeSessions.get(phone)
  const alreadyRegistered = hasRegisteredCredentials(phone) || existing?.registered === true

  // Reuse a registered socket only while its WebSocket is open.
  if (
    !forceNew &&
    existing?.sock &&
    alreadyRegistered &&
    existing.sock.ws?.readyState === 1 &&
    !existing.sock._pairingInProgress
  ) {
    if (tgChatId) existing.tgChatId = tgChatId
    attachHooks(existing.sock, hooks)
    return existing.sock
  }

  // Reuse a pending pairing socket only while it is still open.
  if (
    !forceNew &&
    existing?.sock &&
    existing.sock._pairingInProgress &&
    (
      existing.sock._pairingRequestPending ||
      Number(existing.sock._pairingCodeExpiresAt || 0) > Date.now()
    ) &&
    existing.sock.ws?.readyState === 1
  ) {
    return existing.sock
  }

  // Replace a stale socket without deleting its saved session folder.
  if (!forceNew && existing?.sock) {
    try {
      existing.sock.end?.(new Error('Replacing stale socket'))
    } catch {}

    activeSessions.delete(phone)
    _sessionStarts.delete(phone)
  }

  if (!forceNew && existing && !existing.sock) {
    activeSessions.delete(phone)
    _sessionStarts.delete(phone)
  }

  if (forceNew) {
    console.log(`[${phone}] Force new — clearing old session`)
    await clearSession(phone, {
      clearSettings: false,
      releaseLease: false
    })
    await new Promise(r => setTimeout(r, 800))
  }

  const inFlight = _sessionStarts.get(phone)
  if (inFlight && !forceNew) return inFlight

  const promise = _createSession(phone, tgChatId, hooks)
  _sessionStarts.set(phone, promise)
  try {
    return await promise
  } finally {
    if (_sessionStarts.get(phone) === promise) _sessionStarts.delete(phone)
  }
}

async function _createSession(phone, tgChatId = null, hooks = {}) {
  phone = cleanPhone(phone)
  const sessionDir = path.join(SESSIONS_ROOT, phone)
  fs.mkdirSync(sessionDir, { recursive: true })

  const version = await getBaileysVersion()

  if (isPermanentDisconnecting(phone)) {
    throw new Error('This phone is being permanently disconnected')
  }

  if (!getPhoneLease(phone)) {
    throw new Error('Phone lease was lost before WhatsApp socket creation')
  }

  const { sock, state } = await createWhatsAppSocket({
    sessionDir,
    version,
    browser: Browsers.ubuntu('Chrome'),
    socketOptions: {
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 15000,
      defaultQueryTimeoutMs: 60000,
      emitOwnEvents: true,
      generateHighQualityLinkPreview: false,
      getMessage: async () => ({ conversation: ' ' })
    }
  });

  stormWrap(sock)
  sock._sessionPhone = phone
  activeSessions.set(phone, {
    sock,
    tgChatId,
    retries: 0,
    connected: false,
    registered: Boolean(state.creds?.registered),
    reconnectTimer: null,
    disconnectedSince: null,
    disconnectedAt: null
  })

  attachHooks(sock, hooks)

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      try {
        fs.rmSync(
          path.join(SESSIONS_ROOT, phone, '.storm-logged-out.json'),
          { force: true }
        )
      } catch {}

      const current = activeSessions.get(phone)
      if (!current || current.sock !== sock) return
      sock._pairingInProgress = false
      if (current.reconnectTimer) clearTimeout(current.reconnectTimer)
      activeSessions.set(phone, {
        ...current,
        sock,
        tgChatId,
        connected: true,
        registered: true,
        retries: 0,
        reconnectTimer: null,
        disconnectedSince: null,
        disconnectedAt: null
      })
      console.log(`✅ STORM SUBBOT ${phone} CONNECTED`)
      attachHooks(sock, hooks)

      const connectedLease = getPhoneLease(phone);

      if (hooks.onOpen) {
        await hooks.onOpen(sock, phone).catch(error => {
          console.log('Session onOpen hook error:', error.message);
        });
      }

      // Do not mark a socket online if its callback cleared the session.
      const currentSession = activeSessions.get(phone);
      const currentLease = getPhoneLease(phone);

      if (
        !connectedLease ||
        !currentSession ||
        currentSession.sock !== sock ||
        !currentLease ||
        currentLease.lost ||
        currentLease.released ||
        currentLease.token !== connectedLease.token
      ) {
        console.log(`Skipping stale online update for ${phone}`);
        return;
      }

      await updateCentralPhoneState(phone, 'online', currentLease);
      return
    }

    if (connection === 'close') {
      if (sock._presenceInterval) {
        clearInterval(sock._presenceInterval)
        sock._presenceInterval = null
      }
      const current = activeSessions.get(phone)
      if (!current || current.sock !== sock) return
      const session = current
      const code = lastDisconnect?.error?.output?.statusCode
      console.log(`[${phone}] close code:${code} msg:${lastDisconnect?.error?.message || ''}`)

      if (code === 515) {
        console.log(`[${phone}] 515 restart required — keeping creds, reconnecting in 7s`)
        const t = setTimeout(() => {
          const cur = activeSessions.get(phone)
          if (!cur || cur.reconnectTimer !== t) return
          cur.reconnectTimer = null
          activeSessions.set(phone, cur)
          startSession(phone, tgChatId, false, hooks).catch(() => {})
        }, 7000)
        session.reconnectTimer = t
        activeSessions.set(phone, { ...session, sock: null, connected: false, reconnectTimer: t })
        return
      }

      const isRealLogout = code === DisconnectReason.loggedOut || code === 401
      if (isRealLogout) {
        if (sock._pairingInProgress) {
          // FIX: Pairing failed - DO NOT open a dead socket, DO NOT delete folder.
          // Clear flag, keep folder, keep entry as disconnected.
          // Next /pair will request a FRESH code -> WhatsApp sends fresh push notification.
          console.log(`[${phone}] Pairing not completed — kept folder, next /pair will request fresh code`)
          sock._pairingInProgress = false
          activeSessions.set(phone, { ...session, sock: null, connected: false, disconnectedSince: Date.now(), disconnectedAt: Date.now(), reconnectTimer: null })

          const interruptedLease = getPhoneLease(phone);
          await updateCentralPhoneState(phone, 'interrupted', interruptedLease);
          await releasePhoneLease(phone).catch(() => false);

          if (hooks.onPairingInterrupted) {
            await hooks.onPairingInterrupted(phone, tgChatId).catch(() => {});
          }
          return
        }
        // FIX: Logged out - KEEP FOLDER. Only /disconnect deletes.
try {
  fs.writeFileSync(
    path.join(SESSIONS_ROOT, phone, '.storm-logged-out.json'),
    JSON.stringify({
      phone,
      loggedOutAt: Date.now(),
      reason: lastDisconnect?.error?.message || 'WhatsApp logged out'
    }, null, 2)
  )
} catch (error) {
  console.error(`[${phone}] Could not save logout marker:`, error.message)
}

        // Before this fix, it did rmSync here and TOTAL dropped by itself.
        console.log(`[${phone}] Logged out — KEEPING folder, marked disconnected. Only /disconnect deletes.`)
        activeSessions.set(phone, {
          ...session,
          sock: null,
          connected: false,
          loggedOut: true,
          disconnectedSince: Date.now(),
          disconnectedAt: Date.now(),
          reconnectTimer: null
        })

        const loggedOutLease = getPhoneLease(phone);
        await updateCentralPhoneState(phone, 'logged_out', loggedOutLease);
        await releasePhoneLease(phone).catch(() => false);

        if (hooks.onLoggedOut) {
          await hooks.onLoggedOut(phone, tgChatId).catch(() => {});
        }
        return
      }

      session.retries = (session.retries || 0) + 1
      if (!session.disconnectedSince) session.disconnectedSince = Date.now()
      activeSessions.set(phone, { ...session, sock: null, connected: false, disconnectedAt: Date.now() })

      if (session.retries > 20) {
        console.log(`[${phone}] Max retries — slowing to 8 min`)
        const t = setTimeout(() => {
          if (!activeSessions.has(phone)) return
          const cur = activeSessions.get(phone)
          if (cur?.reconnectTimer !== t) return
          cur.reconnectTimer = null
          activeSessions.set(phone, cur)
          startSession(phone, tgChatId, false, hooks).catch(() => {})
        }, 8 * 60 * 1000)
        session.reconnectTimer = t
        activeSessions.set(phone, { ...session, sock: null, connected: false, reconnectTimer: t })
        return
      }

      const errMsg = lastDisconnect?.error?.message || ''
      const isNetErr = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EFATAL'].some(c => errMsg.includes(c))
      const jitter = Math.random() * 2500
      const delayMs = isNetErr
        ? 4000 + jitter
        : Math.floor(Math.min(5000 * Math.pow(1.55, session.retries - 1), 75_000) + jitter)

      console.log(`[${phone}] Reconnecting in ${Math.round(delayMs / 1000)}s (retry ${session.retries})`)
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
      const t = setTimeout(() => {
        if (!activeSessions.has(phone)) return
        const cur = activeSessions.get(phone)
        if (cur?.reconnectTimer !== t) return
        cur.reconnectTimer = null
        activeSessions.set(phone, cur)
        startSession(phone, tgChatId, false, hooks).catch(() => {})
      }, delayMs)
      session.reconnectTimer = t
      activeSessions.set(phone, { ...session, sock: null, connected: false, reconnectTimer: t })
    }
  })

  return sock
}

export async function resumeSessions(hooks = {}) {
  if (!fs.existsSync(SESSIONS_ROOT)) return
  const phones = fs.readdirSync(SESSIONS_ROOT)
    .filter(d => fs.existsSync(path.join(SESSIONS_ROOT, d, 'creds.json')))
  if (!phones.length) return
  console.log(`\n📂 Resuming ${phones.length} session(s): ${phones.join(', ')}\n`)
  for (const phone of phones) {
    if (!hasRegisteredCredentials(phone)) {
      console.log(`[${phone}] Skipping unregistered (incomplete pairing)`)
      continue
    }
    try {
      await startSession(phone, null, false, hooks)
    } catch (e) {
      console.error(`[${phone}] Resume error:`, e.message)
    }
    await new Promise(r => setTimeout(r, 2000 + Math.random() * 2000))
  }
}

export { SESSIONS_ROOT }
