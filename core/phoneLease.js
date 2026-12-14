import 'dotenv/config';

import {
  claimNumber,
  renewNumber,
  releaseNumber
} from '../ServerAPI/store.js';

const LEASE_SECONDS = 180;
const RENEW_INTERVAL = 30000;

const leases = new Map();
const pendingClaims = new Map();
const releasing = new Set();

function cleanPhone(number) {
  let phone = String(number || '').replace(/[^0-9]/g, '');
  if (phone.startsWith('0')) phone = phone.slice(1);
  return phone;
}

function getServerId() {
  const id = String(process.env.SERVER_ID || '').trim();

  if (!/^[a-zA-Z0-9_-]{3,50}$/.test(id)) {
    throw new Error('SERVER_ID is missing or invalid in .env');
  }

  return id;
}

export function getPhoneLease(number) {
  return leases.get(cleanPhone(number)) || null;
}

// Clear a locally held lease after the central database
// has already completed a permanent disconnect.
export function forgetPhoneLease(number, expectedToken) {
  const phone = cleanPhone(number);
  if (!phone) return false;

  const lease = leases.get(phone);
  if (!lease) return false;

  if (expectedToken && lease.token !== expectedToken) {
    return false;
  }

  lease.released = true;

  if (lease.timer) {
    clearInterval(lease.timer);
    lease.timer = null;
  }

  if (leases.get(phone) === lease) {
    leases.delete(phone);
  }

  return true;
}

export async function ensurePhoneLease(number, options = {}) {
  const phone = cleanPhone(number);

  if (!phone || phone.length < 8 || phone.length > 15) {
    throw new Error('Invalid phone number for lease');
  }

  if (releasing.has(phone)) {
    throw new Error('Phone lease is currently being released');
  }

  const existing = leases.get(phone);
  if (existing && !existing.released && !existing.lost) {
    return existing;
  }

  const pending = pendingClaims.get(phone);
  if (pending) return pending;

  const claimPromise = (async () => {
    const serverId = getServerId();

    const claimStartedAt = Date.now();
    const result = await claimNumber(phone, serverId, LEASE_SECONDS);

    if (!result.claimed || !result.assignment?.lease_token) {
      const assignedServer = result.assignment?.server_id || 'another server';
      throw new Error(`Phone +${phone} is already assigned to ${assignedServer}`);
    }

    const lease = {
      phone,
      serverId,
      token: result.assignment.lease_token,
      expiresAt: claimStartedAt + LEASE_SECONDS * 1000,
      timer: null,
      busy: false,
      lost: false,
      released: false,
      onLost: options.onLost
    };

    leases.set(phone, lease);

    lease.timer = setInterval(async () => {
      if (lease.busy || lease.lost || lease.released) return;

      lease.busy = true;

      try {
        const renewalStartedAt = Date.now();
        const renewed = await renewNumber(
          phone,
          serverId,
          lease.token,
          LEASE_SECONDS
        );

        if (lease.released) return;

        if (!renewed.renewed) {
          const error = new Error(
            'Phone lease is no longer owned by this server'
          );
          error.code = 'PHONE_LEASE_NOT_OWNED';
          throw error;
        }

        lease.expiresAt = renewalStartedAt + LEASE_SECONDS * 1000;
      } catch (error) {
        if (lease.released) return;

        if (error?.code !== 'PHONE_LEASE_NOT_OWNED') {
          if (Date.now() < lease.expiresAt - 10000) {
            console.error(
              '[LEASE] Renewal request failed; will retry:',
              error?.message || String(error)
            );
            return;
          }

          error = new Error(
            'Could not verify phone lease before its expiry'
          );
          error.code = 'PHONE_LEASE_UNVERIFIED';
        }

        lease.lost = true;

        if (lease.timer) {
          clearInterval(lease.timer);
          lease.timer = null;
        }

        if (leases.get(phone) === lease) {
          leases.delete(phone);
        }

        console.error(`[LEASE] Lost ownership of +${phone}:`, error.message);

        try {
          await lease.onLost?.(error);
        } catch (callbackError) {
          console.error(
            '[LEASE] Lost-lease callback failed:',
            callbackError.message
          );
        }
      } finally {
        lease.busy = false;
      }
    }, RENEW_INTERVAL);

    lease.timer.unref?.();

    console.log(`[LEASE] Phone +${phone} assigned to ${serverId}`);

    return lease;
  })();

  pendingClaims.set(phone, claimPromise);

  try {
    return await claimPromise;
  } finally {
    if (pendingClaims.get(phone) === claimPromise) {
      pendingClaims.delete(phone);
    }
  }
}

export async function releasePhoneLease(number) {
  const phone = cleanPhone(number);
  if (!phone) return false;

  if (releasing.has(phone)) return false;
  releasing.add(phone);

  try {
    // Wait for any claim already in progress to finish.
    const pending = pendingClaims.get(phone);
    if (pending) {
      try {
        await pending;
      } catch {}
    }

    const lease = leases.get(phone);
    if (!lease) return false;

    lease.released = true;

    if (lease.timer) {
      clearInterval(lease.timer);
      lease.timer = null;
    }

    if (leases.get(phone) === lease) {
      leases.delete(phone);
    }

    try {
      return await releaseNumber(phone, lease.serverId, lease.token);
    } catch (error) {
      console.error(
        `[LEASE] Release failed for +${phone}:`,
        error.message
      );
      return false;
    }
  } finally {
    releasing.delete(phone);
  }
}
