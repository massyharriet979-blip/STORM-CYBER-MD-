import 'dotenv/config';

import {
  getPhoneLease,
  ensurePhoneLease,
  releasePhoneLease,
  forgetPhoneLease
} from './phoneLease.js';

const POLL_INTERVAL = 3000;
const REQUEST_TIMEOUT = 15000;

let runnerStarted = false;
let runnerStopped = true;
let heartbeatTimer = null;
let lifecycleToken = 0;

function getConfig() {
  const baseUrl = String(process.env.CENTRAL_API_URL || '')
    .trim()
    .replace(/\/+$/, '');

  const serverId = String(process.env.SERVER_ID || '').trim();

  let token = String(process.env.CENTRAL_WORKER_TOKEN || '').trim();

  // Prefer the existing worker key map when no separate token is set.
  if (!token && process.env.CENTRAL_WORKER_KEYS) {
    try {
      const keyMap = JSON.parse(process.env.CENTRAL_WORKER_KEYS);

      if (
        keyMap &&
        typeof keyMap === 'object' &&
        !Array.isArray(keyMap) &&
        typeof keyMap[serverId] === 'string'
      ) {
        token = keyMap[serverId].trim();
      }
    } catch {
      throw new Error('CENTRAL_WORKER_KEYS_INVALID');
    }
  }

  if (!baseUrl || !token || !serverId) {
    return null;
  }

  let parsed;

  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('CENTRAL_API_URL is invalid');
  }

  if (
    parsed.protocol !== 'https:' &&
    parsed.hostname !== 'localhost' &&
    parsed.hostname !== '127.0.0.1'
  ) {
    throw new Error('Central API must use HTTPS');
  }

  return { baseUrl, token, serverId };
}

async function centralRequest(path, method = 'GET', body) {
  const config = getConfig();

  if (!config) {
    throw new Error('CENTRAL_WORKER_CONFIGURATION_MISSING');
  }

  const response = await fetch(`${config.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT)
  });

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error('CENTRAL_API_INVALID_RESPONSE');
  }

  if (!response.ok || data?.ok !== true) {
    throw new Error(
      data?.error || `CENTRAL_API_HTTP_${response.status}`
    );
  }

  return data;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function cleanPhone(value) {
  return String(value || '').replace(/[^0-9]/g, '');
}

async function registerConnectedOwner(task) {
  const phone = cleanPhone(task.phone);
  const lease = getPhoneLease(phone);

  if (!lease?.token) {
    throw new Error('PHONE_LEASE_NOT_AVAILABLE');
  }

  const ownerType =
    task.requester_type === 'telegram'
      ? 'telegram'
      : task.requester_type === 'pair_server'
        ? 'web'
        : null;

  if (!ownerType || !task.requester_id) {
    throw new Error('INVALID_TASK_OWNER');
  }

  const registration = await centralRequest(
    '/worker/phones/owner/register',
    'POST',
    {
      phone,
      owner_type: ownerType,
      owner_id: String(task.requester_id),
      lease_token: lease.token
    }
  );

  if (registration.registered !== true) {
    throw new Error('PHONE_OWNER_REGISTRATION_FAILED');
  }
}

function safeSessionInfo(phone) {
  if (typeof global.getWhatsAppSessionInfo !== 'function') {
    throw new Error('SESSION_INFO_NOT_AVAILABLE');
  }

  const info = global.getWhatsAppSessionInfo(phone);

  if (!info || typeof info !== 'object') {
    throw new Error('SESSION_INFO_UNAVAILABLE');
  }

  return {
    exists: info.exists === true,
    connected: info.connected === true,
    registered: info.registered === true,
    status: String(info.status || 'unknown').slice(0, 40),
    reason: String(info.reason || '').slice(0, 120)
  };
}

async function disconnectOwnedPhone(task, phone) {
  const ownerType =
    task.requester_type === 'telegram'
      ? 'telegram'
      : task.requester_type === 'pair_server'
        ? 'web'
        : null;

  if (!ownerType || !task.requester_id) {
    throw new Error('INVALID_TASK_OWNER');
  }

  const ownerResponse = await centralRequest(
    `/worker/phones/${encodeURIComponent(phone)}/owner`
  );

  const owner = ownerResponse.owner;
  const config = getConfig();
  const lease = getPhoneLease(phone);

  if (
    !owner ||
    owner.owner_type !== ownerType ||
    String(owner.owner_id) !== String(task.requester_id) ||
    owner.server_id !== config.serverId
  ) {
    throw new Error('PHONE_NOT_OWNED_BY_REQUESTER');
  }

  if (!lease?.token || lease.token !== owner.lease_token) {
    throw new Error('PHONE_LEASE_NOT_AVAILABLE');
  }

  const {
    permanentlyDisconnectWorkerPhone
  } = await import('./permanentDisconnect.js');

  const expected = {
    owner_type: ownerType,
    owner_id: String(task.requester_id),
    server_id: config.serverId,
    lease_token: lease.token
  };

  const disconnected = await permanentlyDisconnectWorkerPhone(
    phone,
    expected,
    {
      getCurrentOwner: async () => {
        const result = await centralRequest(
          `/worker/phones/${encodeURIComponent(phone)}/owner`
        );
        return result.owner || null;
      },

      finalizeCentral: async ownership => {
        const result = await centralRequest(
          '/worker/phones/permanent-disconnect',
          'POST',
          {
            phone,
            owner_type: ownership.owner_type,
            owner_id: ownership.owner_id,
            lease_token: ownership.lease_token
          }
        );

        return result.disconnected === true;
      }
    }
  );

  return { disconnected: disconnected === true };
}

async function processTask(task) {
  if (
    typeof task?.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(task.id) ||
    typeof task?.phone !== 'string'
  ) {
    throw new Error('INVALID_WORKER_TASK');
  }

  if (!['pair', 'session_info', 'disconnect'].includes(task.task_type)) {
    throw new Error('TASK_TYPE_NOT_ENABLED');
  }

  const phone = cleanPhone(task.phone);

  if (phone.length < 8 || phone.length > 15) {
    throw new Error('INVALID_TASK_PHONE');
  }

  await centralRequest(
    `/worker/tasks/${encodeURIComponent(task.id)}/running`,
    'POST',
    {}
  );

  let result;

  if (task.task_type === 'pair') {
    if (typeof global.requestPairFromEngine !== 'function') {
      throw new Error('PAIRING_ENGINE_NOT_READY');
    }

    const existingLease = getPhoneLease(phone);
    let ownerRegistered = false;

    try {
      await ensurePhoneLease(phone, {
        onLost: async error => {
          await global.subbotHooks?.onLeaseLost?.(phone, error);
        }
      });
    } catch {
      throw new Error('PHONE_LEASE_NOT_AVAILABLE');
    }

    try {
      const pairingCode = await global.requestPairFromEngine(phone, {
        onConnected: async () => {
          try {
            await registerConnectedOwner(task);
            ownerRegistered = true;
          } catch (error) {
            await releasePhoneLease(phone);
            throw error;
          }
        }
      });

      if (
        typeof pairingCode !== 'string' ||
        !pairingCode.trim()
      ) {
        throw new Error('PAIRING_CODE_NOT_RETURNED');
      }

      result = {
        pairing_code: pairingCode.trim()
      };
    } catch (error) {
      // Release only a lease newly claimed by this pairing attempt.
      // Keep an existing lease, or one whose owner was registered.
      if (!existingLease && !ownerRegistered) {
        await releasePhoneLease(phone);
      }

      throw error;
    }

  } else if (task.task_type === 'session_info') {
    result = safeSessionInfo(phone);

  } else if (task.task_type === 'disconnect') {
    result = await disconnectOwnedPhone(task, phone);

  } else {
    throw new Error('TASK_TYPE_NOT_ENABLED');
  }

  await centralRequest(
    `/worker/tasks/${encodeURIComponent(task.id)}/complete`,
    'POST',
    { result }
  );
}

async function failTask(taskId, error, taskType) {
  if (!taskId) return;

  const safeErrors = new Set([
    'INVALID_WORKER_TASK',
    'INVALID_TASK_PHONE',
    'PAIRING_ENGINE_NOT_READY',
    'PAIRING_CODE_NOT_RETURNED',
    'TASK_TYPE_NOT_ENABLED',
    'SESSION_INFO_NOT_AVAILABLE',
    'SESSION_INFO_UNAVAILABLE',
    'PHONE_LEASE_NOT_AVAILABLE',
    'INVALID_TASK_OWNER',
    'PHONE_NOT_OWNED_BY_REQUESTER',
    'DISCONNECT_ENGINE_NOT_READY',
    'PHONE_LEASE_NOT_AVAILABLE',
    'DISCONNECT_FAILED'
  ]);

  const fallback =
    taskType === 'disconnect'
      ? 'DISCONNECT_FAILED'
      : taskType === 'session_info'
        ? 'SESSION_INFO_UNAVAILABLE'
        : 'FAILED_TO_GENERATE_PAIRING_CODE';

  const message = safeErrors.has(error?.message)
    ? error.message
    : fallback;

  try {
    await centralRequest(
      `/worker/tasks/${encodeURIComponent(taskId)}/fail`,
      'POST',
      { error_message: message }
    );
  } catch (failure) {
    console.error(
      '[WORKER TASK] Could not report task failure:',
      failure.message
    );
  }
}

async function pollLoop() {
  while (!runnerStopped) {
    try {
      const response = await centralRequest(
        '/worker/tasks/claim',
        'POST',
        {}
      );

      const task = response.task;

      if (task) {
        try {
          await processTask(task);
        } catch (error) {
          console.error(
            '[WORKER TASK] Task failed:',
            error.message
          );

          await failTask(task.id, error, task.task_type);
        }
      }
    } catch (error) {
      console.error(
        '[WORKER TASK] Central API request failed:',
        error.message
      );
    }

    if (!runnerStopped) {
      await sleep(POLL_INTERVAL);
    }
  }
}

export async function startWorkerTaskRunner() {
  if (runnerStarted) return true;

  const config = getConfig();

  if (!config) {
    console.log(
      '[WORKER TASK] Waiting for CENTRAL_API_URL and CENTRAL_WORKER_TOKEN'
    );
    return false;
  }

  const currentToken = ++lifecycleToken;
  runnerStopped = false;

  try {
    await centralRequest('/worker/readiness', 'POST', {
      ready: true
    });
  } catch (error) {
    runnerStopped = true;
    console.error(
      '[WORKER TASK] Could not report worker readiness:',
      error.message
    );
    return false;
  }

  if (currentToken !== lifecycleToken || runnerStopped) {
    try {
      await centralRequest('/worker/readiness', 'POST', {
        ready: false
      });
    } catch {}
    return false;
  }

  runnerStarted = true;

  console.log(
    `[WORKER TASK] Ready for ${config.serverId}`
  );

  heartbeatTimer = setInterval(() => {
    centralRequest('/worker/heartbeat', 'POST', {})
      .catch(error => {
        console.error(
          '[WORKER TASK] Heartbeat failed:',
          error.message
        );
      });
  }, 30000);

  // Keep polling alive if an unexpected error escapes pollLoop().
  void (async () => {
    while (!runnerStopped && currentToken === lifecycleToken) {
      try {
        await pollLoop();
      } catch (error) {
        console.error(
          '[WORKER TASK] Polling crashed; recovery will retry:',
          error.message
        );
      }

      if (!runnerStopped && currentToken === lifecycleToken) {
        await sleep(5000);
      }
    }
  })();

  return true;
}

export async function stopWorkerTaskRunner() {
  ++lifecycleToken;
  runnerStopped = true;
  runnerStarted = false;

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  try {
    if (getConfig()) {
      await centralRequest('/worker/readiness', 'POST', {
        ready: false
      });
    }
  } catch (error) {
    console.error(
      '[WORKER TASK] Could not report starting status:',
      error.message
    );
  }
}
