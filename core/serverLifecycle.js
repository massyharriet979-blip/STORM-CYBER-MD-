import 'dotenv/config';

import {
  registerServer
} from '../ServerAPI/store.js';

let registeredServerId = null;

export async function startServerLifecycle() {
  const serverId = String(process.env.SERVER_ID || '').trim();

  if (!/^[a-zA-Z0-9_-]{3,50}$/.test(serverId)) {
    throw new Error('SERVER_ID is missing or invalid in .env');
  }

  if (registeredServerId === serverId) {
    return;
  }

  const serverName = process.env.SERVER_NAME || serverId;

  await registerServer(serverId, {
    name: serverName
  });

  registeredServerId = serverId;

  console.log(`[Server] Registered as starting: ${serverId}`);
}
