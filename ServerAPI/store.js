import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Missing SUPABASE_URL or SUPABASE_SECRET_KEY in .env'
  );
}

const db = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false
  }
});

function throwIfError(error, action) {
  if (error) {
    throw new Error(`Supabase ${action} failed: ${error.message}`);
  }
}

// Register this hosting server in the shared database.
export async function registerServer(serverId, details = {}) {
  const now = new Date().toISOString();

  const { data, error } = await db
    .from('server_registry')
    .upsert({
      server_id: serverId,
      server_name: String(details.name || serverId).slice(0, 60),
      status: 'starting',
      last_heartbeat: now,
      updated_at: now
    }, {
      onConflict: 'server_id'
    })
    .select()
    .single();

  throwIfError(error, 'server registration');

  return data;
}

// Update the server's heartbeat.
export async function heartbeatServer(serverId) {
  const now = new Date().toISOString();

  const { data, error } = await db
    .from('server_registry')
    .update({
      last_heartbeat: now,
      updated_at: now
    })
    .eq('server_id', serverId)
    .select('server_id')
    .maybeSingle();

  throwIfError(error, 'heartbeat');

  return Boolean(data);
}

// Claim a phone using the atomic Supabase function.
export async function claimNumber(
  number,
  serverId,
  leaseSeconds = 90
) {
  const { data, error } = await db.rpc(
    'claim_phone_assignment',
    {
      p_phone: String(number),
      p_server_id: String(serverId),
      p_lease_seconds: leaseSeconds
    }
  );

  throwIfError(error, 'phone assignment');

  if (!data || typeof data.claimed !== 'boolean') {
    throw new Error('Supabase returned an invalid claim response');
  }

  return {
    claimed: data.claimed,
    assignment: data.assignment
  };
}

// Release a phone only if this server owns its assignment.
export async function releaseNumber(number, serverId, leaseToken) {
  if (!leaseToken) {
    throw new Error('Missing lease token for phone release');
  }

  const { data, error } = await db.rpc(
    'release_phone_assignment',
    {
      p_phone: String(number),
      p_server_id: String(serverId),
      p_lease_token: leaseToken
    }
  );

  throwIfError(error, 'phone release');

  return data === true;
}

// Mark a registered server as offline.
export async function markServerOffline(serverId) {
  const now = new Date().toISOString();

  const { data, error } = await db
    .from('server_registry')
    .update({
      status: 'offline',
      updated_at: now
    })
    .eq('server_id', serverId)
    .select('server_id')
    .maybeSingle();

  throwIfError(error, 'mark server offline');

  return Boolean(data);
}

// Renew a phone assignment using its current lease token.
export async function renewNumber(
  number,
  serverId,
  leaseToken,
  leaseSeconds = 90
) {
  const { data, error } = await db.rpc(
    'renew_phone_assignment',
    {
      p_phone: String(number),
      p_server_id: String(serverId),
      p_lease_token: leaseToken,
      p_lease_seconds: leaseSeconds
    }
  );

  throwIfError(error, 'phone lease renewal');

  if (!data || typeof data.renewed !== 'boolean') {
    throw new Error(
      'Supabase returned an invalid phone lease renewal response'
    );
  }

  return {
    renewed: data.renewed,
    assignment: data.assignment || null
  };
}

// Register the owner only after the phone connects successfully.
// Supabase prevents a different owner from taking an already-owned phone.
export async function registerPhoneOwner(
  phone,
  ownerType,
  ownerId,
  leaseToken,
  serverId = process.env.SERVER_ID
) {
  if (!leaseToken) {
    throw new Error('Missing phone lease token');
  }
  const { data, error } = await db.rpc(
    'register_phone_owner',
    {
      p_phone: String(phone),
      p_owner_type: String(ownerType),
      p_owner_id: String(ownerId),
      p_server_id: String(serverId),
      p_lease_token: leaseToken
    }
  );

  throwIfError(error, 'phone owner registration');

  return data === true;
}

// Read the existing owner of a phone from the central registry.
export async function getPhoneOwner(phone) {
  const { data, error } = await db
    .from('phone_registry')
    .select('owner_type, owner_id, server_id, lease_token')
    .eq('phone', String(phone))
    .maybeSingle();

  throwIfError(error, 'phone owner lookup');

  return data || null;
}

// Update phone status only when the current server and lease token match.
export async function updatePhoneState(
  phone,
  serverId,
  leaseToken,
  state
) {
  if (!leaseToken) {
    throw new Error('Missing lease token for phone status update');
  }

  const { data, error } = await db.rpc('update_phone_state', {
    p_phone: String(phone),
    p_server_id: String(serverId),
    p_lease_token: leaseToken,
    p_state: String(state)
  });

  throwIfError(error, 'phone status update');

  return data === true;
}


// Permanently remove a phone only after verifying its exact owner and lease.
export async function permanentlyDisconnectPhone(
  phone,
  ownerType,
  ownerId,
  leaseToken,
  serverId = process.env.SERVER_ID
) {
  if (!leaseToken) {
    throw new Error('Missing lease token for permanent phone disconnect');
  }

  if (!serverId) {
    throw new Error('Missing server ID for permanent phone disconnect');
  }

  const { data, error } = await db.rpc(
    'permanently_disconnect_phone',
    {
      p_phone: String(phone),
      p_owner_type: String(ownerType),
      p_owner_id: String(ownerId),
      p_server_id: String(serverId),
      p_lease_token: leaseToken
    }
  );

  throwIfError(error, 'permanent phone disconnect');

  return data === true;
}
