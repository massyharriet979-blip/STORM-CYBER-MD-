import {
  getPhoneOwner,
  permanentlyDisconnectPhone
} from '../ServerAPI/store.js'

import {
  getPhoneLease,
  forgetPhoneLease
} from './phoneLease.js'

import {
  cleanPhone,
  stopSessionForPermanentDisconnect,
  allowPermanentDisconnectSession
} from '../whatsapp/pairManager.js'

import {
  quarantinePhoneFiles,
  restorePhoneQuarantine,
  finalizePhoneQuarantine
} from './permanentDisconnectStorage.js'

function sameOwner(current, expected) {
  if (!current) return false

  return (
    String(current.owner_type) === String(expected.owner_type) &&
    String(current.owner_id) === String(expected.owner_id) &&
    String(current.server_id) === String(expected.server_id) &&
    String(current.lease_token) === String(expected.lease_token)
  )
}

function clearLocalReferences(phone) {
  global.subbots?.delete(phone)
  global.sessionMeta?.delete(phone)

  if (Array.isArray(global.subbotOwners)) {
    global.subbotOwners = global.subbotOwners.filter(
      item => cleanPhone(item) !== phone
    )
  }

  try {
    global.syncConnectedCount?.()
  } catch {}

  try {
    import('../lib/context.js').then(({ clearConfigCache }) => {
      clearConfigCache(`./database/prefix_${phone}.json`)
      clearConfigCache(`database/prefix_${phone}.json`)
    }).catch(() => {})
  } catch {}
}


// Worker-owned permanent disconnect using the shared quarantine system.
// Central API remains responsible for the final ownership operation.
export async function permanentlyDisconnectWorkerPhone(
  number,
  ownership,
  {
    getCurrentOwner,
    finalizeCentral
  } = {}
) {
  const phone = cleanPhone(number)

  const expected = {
    owner_type: String(ownership?.owner_type || ''),
    owner_id: String(ownership?.owner_id || ''),
    server_id: String(ownership?.server_id || ''),
    lease_token: String(ownership?.lease_token || '')
  }

  if (!/^[0-9]{8,15}$/.test(phone)) {
    throw new Error('Invalid phone number')
  }

  if (
    !['telegram', 'web'].includes(expected.owner_type) ||
    !expected.owner_id ||
    !expected.server_id ||
    !expected.lease_token
  ) {
    throw new Error('Invalid permanent disconnect ownership')
  }

  if (
    typeof getCurrentOwner !== 'function' ||
    typeof finalizeCentral !== 'function'
  ) {
    throw new Error('Permanent disconnect callbacks are missing')
  }

  const localServerId = String(process.env.SERVER_ID || '').trim()

  if (!localServerId || localServerId !== expected.server_id) {
    throw new Error('Phone belongs to another server')
  }

  const lease = getPhoneLease(phone)

  if (!lease?.token || lease.token !== expected.lease_token) {
    throw new Error('PHONE_LEASE_NOT_AVAILABLE')
  }

  const initialOwner = await getCurrentOwner()

  if (!sameOwner(initialOwner, expected)) {
    throw new Error('PHONE_NOT_OWNED_BY_REQUESTER')
  }

  await stopSessionForPermanentDisconnect(phone)

  try {
    quarantinePhoneFiles(phone, expected)
  } catch (error) {
    try {
      restorePhoneQuarantine(phone)
      allowPermanentDisconnectSession(phone)
    } catch (restoreError) {
      throw new Error(
        `Quarantine recovery required: ${error.message}; ${restoreError.message}`
      )
    }

    throw error
  }

  const beforeRpc = await getCurrentOwner()

  if (!sameOwner(beforeRpc, expected)) {
    throw new Error(
      'Ownership changed during disconnect. Recovery files preserved.'
    )
  }

  let removed = false
  let rpcError = null

  try {
    removed = await finalizeCentral(expected) === true
  } catch (error) {
    rpcError = error
  }

  if (!removed) {
    let afterRpc

    try {
      afterRpc = await getCurrentOwner()
    } catch (error) {
      throw new Error(
        `Cannot verify central ownership. Recovery files preserved: ${error.message}`
      )
    }

    if (!afterRpc) {
      // The central operation succeeded but its response may have been lost.
      removed = true
    } else if (sameOwner(afterRpc, expected)) {
      try {
        restorePhoneQuarantine(phone)
        allowPermanentDisconnectSession(phone)
      } catch (restoreError) {
        throw new Error(
          `Central ownership remains. Recovery required: ${restoreError.message}`
        )
      }

      throw new Error(
        rpcError?.message ||
        'Central API rejected disconnect. Original files restored.'
      )
    } else {
      throw new Error(
        'Ownership changed. Recovery files preserved for safety.'
      )
    }
  }

  // Only remove quarantined files after central ownership is gone.
  finalizePhoneQuarantine(phone, expected)

  forgetPhoneLease(phone, expected.lease_token)
  clearLocalReferences(phone)
  allowPermanentDisconnectSession(phone)

  return true
}

export async function permanentlyDisconnectTelegramPhone(
  number,
  telegramUserId
) {
  const phone = cleanPhone(number)
  const ownerId = String(telegramUserId || '')

  if (!/^[0-9]{8,15}$/.test(phone)) {
    throw new Error('Invalid phone number')
  }

  if (!ownerId) {
    throw new Error('Missing Telegram user ID')
  }

  const owner = await getPhoneOwner(phone)

  if (!owner) {
    throw new Error('No central ownership record found for this phone')
  }

  if (
    owner.owner_type !== 'telegram' ||
    String(owner.owner_id) !== ownerId
  ) {
    throw new Error('This phone is not owned by your Telegram account')
  }

  if (!owner.server_id || !owner.lease_token) {
    throw new Error('Central ownership record is missing lease information')
  }

  const localServerId = String(process.env.SERVER_ID || '').trim()

  if (!localServerId || String(owner.server_id) !== localServerId) {
    throw new Error(
      'This phone is assigned to another server. Disconnect it from its owning server.'
    )
  }

  const expected = {
    owner_type: 'telegram',
    owner_id: ownerId,
    server_id: String(owner.server_id),
    lease_token: String(owner.lease_token)
  }

  await stopSessionForPermanentDisconnect(phone)

  let quarantine

  try {
    quarantine = quarantinePhoneFiles(phone, expected)
  } catch (error) {
    // If quarantine was only partly completed, restore what was moved.
    try {
      restorePhoneQuarantine(phone)
      allowPermanentDisconnectSession(phone)
    } catch (restoreError) {
      throw new Error(
        `Quarantine failed and recovery is required: ${error.message}; ${restoreError.message}`
      )
    }

    throw error
  }

  // Confirm ownership still matches immediately before the central RPC.
  const beforeRpc = await getPhoneOwner(phone)

  if (!sameOwner(beforeRpc, expected)) {
    throw new Error(
      'Ownership changed during disconnection. Recovery files were preserved for safety.'
    )
  }

  let removed = false
  let rpcError = null

  try {
    removed = await permanentlyDisconnectPhone(
      phone,
      'telegram',
      ownerId,
      expected.lease_token,
      expected.server_id
    )
  } catch (error) {
    rpcError = error
  }

  if (!removed) {
    // The RPC may have succeeded even if its response was lost.
    const afterRpc = await getPhoneOwner(phone)

    if (!afterRpc) {
      removed = true
    } else if (sameOwner(afterRpc, expected)) {
      try {
        restorePhoneQuarantine(phone)
        allowPermanentDisconnectSession(phone)
      } catch (restoreError) {
        throw new Error(
          `Supabase did not remove ownership. Recovery is required: ${restoreError.message}`
        )
      }

      throw new Error(
        rpcError?.message ||
        'Supabase rejected permanent disconnection. Local files were restored.'
      )
    } else {
      throw new Error(
        'Phone ownership changed. Recovery files were preserved; no other owner data was touched.'
      )
    }
  }

  // Supabase has removed the exact owner record. Only now destroy quarantine.
  finalizePhoneQuarantine(phone, expected)

  forgetPhoneLease(phone, expected.lease_token)
  clearLocalReferences(phone)
  allowPermanentDisconnectSession(phone)

  return true
}
