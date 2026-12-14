
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(process.cwd())
const SESSIONS = path.join(ROOT, 'sessions')
const DATABASE = path.join(ROOT, 'database')
const PENDING = path.join(DATABASE, 'permanent-disconnect-pending')

const PREFIXES = [
  'ai_history',
  'ai_settings',
  'antibug',
  'antidelete',
  'antigroupmention',
  'antilink',
  'antilink2',
  'antilink2_warns',
  'automute',
  'lang',
  'mode',
  'prefix',
  'sudo',
  'vip',
  'warns',
  'warnlimit'
]

const OWNER_FIELDS = [
  'owner_type',
  'owner_id',
  'server_id',
  'lease_token'
]

function validPhone(value) {
  const digits = String(value || '').replace(/[^0-9]/g, '')
  const phone = digits.startsWith('0')
    ? digits.slice(1)
    : digits

  if (!/^[0-9]{8,15}$/.test(phone)) {
    throw new Error('Invalid phone number')
  }

  return phone
}

function exists(file) {
  try {
    fs.lstatSync(file)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

// Reject paths outside the project and symbolic links.
function assertSafePath(target) {
  const resolved = path.resolve(target)
  const relative = path.relative(ROOT, resolved)

  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Unsafe path outside project: ${resolved}`)
  }

  let current = ROOT

  const rootStat = fs.lstatSync(ROOT)

  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Project root is not a safe directory')
  }

  if (!relative) return resolved

  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)

    if (!exists(current)) continue

    const stat = fs.lstatSync(current)

    if (stat.isSymbolicLink()) {
      throw new Error(`Symbolic link rejected: ${current}`)
    }
  }

  return resolved
}

function ensureSafeDirectory(directory) {
  assertSafePath(directory)
  fs.mkdirSync(directory, { recursive: true })
  assertSafePath(directory)

  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error(`Expected a directory: ${directory}`)
  }
}

function saveManifest(file, manifest) {
  assertSafePath(file)

  const temporary = `${file}.tmp`

  assertSafePath(temporary)

  if (exists(temporary)) {
    throw new Error('Temporary recovery manifest already exists')
  }

  fs.writeFileSync(
    temporary,
    JSON.stringify(manifest, null, 2),
    { flag: 'wx' }
  )

  assertSafePath(temporary)

  fs.renameSync(temporary, file)

  assertSafePath(file)
}

function expectedMoves(phone, pendingDir) {
  const moves = [
    {
      source: path.join(SESSIONS, phone),
      destination: path.join(pendingDir, 'session')
    }
  ]

  for (const prefix of PREFIXES) {
    const filename = `${prefix}_${phone}.json`

    moves.push({
      source: path.join(DATABASE, filename),
      destination: path.join(
        pendingDir,
        'settings',
        filename
      )
    })
  }

  moves.push({
    source: path.join(DATABASE, 'disconnected-settings', phone),
    destination: path.join(pendingDir, 'archives')
  })

  return moves
}

// Never trust paths stored in recovery.json.
// Rebuild the expected paths and compare every entry.
function validateManifest(manifest, phone, pendingDir) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Recovery record is invalid')
  }

  if (
    manifest.phone !== phone ||
    !Array.isArray(manifest.moves)
  ) {
    throw new Error('Recovery record does not match this phone')
  }

  if (!manifest.ownership || typeof manifest.ownership !== 'object') {
    throw new Error('Recovery ownership record is invalid')
  }

  for (const key of OWNER_FIELDS) {
    if (!manifest.ownership[key]) {
      throw new Error(`Recovery ownership is missing: ${key}`)
    }
  }

  const expected = expectedMoves(phone, pendingDir)

  if (manifest.moves.length !== expected.length) {
    throw new Error('Recovery move list is incomplete or altered')
  }

  for (let i = 0; i < expected.length; i++) {
    const actual = manifest.moves[i]
    const wanted = expected[i]

    if (
      !actual ||
      path.resolve(actual.source) !== path.resolve(wanted.source) ||
      path.resolve(actual.destination) !== path.resolve(wanted.destination)
    ) {
      throw new Error('Unsafe or altered recovery path detected')
    }

    assertSafePath(wanted.source)
    assertSafePath(wanted.destination)
  }

  return true
}

function readManifest(phone) {
  const pendingDir = path.join(PENDING, phone)
  const manifestPath = path.join(pendingDir, 'recovery.json')

  assertSafePath(PENDING)
  assertSafePath(pendingDir)
  assertSafePath(manifestPath)

  if (!exists(manifestPath)) {
    throw new Error(`No recovery record found for +${phone}`)
  }

  if (!fs.lstatSync(manifestPath).isFile()) {
    throw new Error('Recovery manifest is not a regular file')
  }

  const manifest = JSON.parse(
    fs.readFileSync(manifestPath, 'utf8')
  )

  validateManifest(manifest, phone, pendingDir)

  return {
    pendingDir,
    manifestPath,
    manifest
  }
}

function verifyOwnership(expected, actual) {
  for (const key of OWNER_FIELDS) {
    if (
      String(actual?.[key] || '') !==
      String(expected?.[key] || '')
    ) {
      throw new Error('Ownership does not match the recovery record')
    }
  }
}

function assertNoSymlinksInside(directory) {
  assertSafePath(directory)

  if (!exists(directory)) return

  const stat = fs.lstatSync(directory)

  if (stat.isSymbolicLink()) {
    throw new Error(`Symbolic link rejected: ${directory}`)
  }

  if (!stat.isDirectory()) return

  for (const name of fs.readdirSync(directory)) {
    assertNoSymlinksInside(path.join(directory, name))
  }
}

export function quarantinePhoneFiles(number, ownership) {
  const phone = validPhone(number)
  const pendingDir = path.join(PENDING, phone)

  assertSafePath(SESSIONS)
  assertSafePath(DATABASE)
  assertSafePath(PENDING)
  assertSafePath(pendingDir)

  if (exists(pendingDir)) {
    throw new Error(
      `A recovery folder already exists for +${phone}`
    )
  }

  for (const key of OWNER_FIELDS) {
    if (!ownership?.[key]) {
      throw new Error(`Missing ownership field: ${key}`)
    }
  }

  const moves = expectedMoves(phone, pendingDir)

  for (const item of moves) {
    assertSafePath(item.source)
    assertSafePath(item.destination)
  }

  const manifest = {
    phone,
    ownership: {
      owner_type: String(ownership.owner_type),
      owner_id: String(ownership.owner_id),
      server_id: String(ownership.server_id),
      lease_token: String(ownership.lease_token)
    },
    stage: 'preparing',
    moves,
    created_at: new Date().toISOString()
  }

  ensureSafeDirectory(PENDING)
  ensureSafeDirectory(pendingDir)

  const manifestPath = path.join(pendingDir, 'recovery.json')

  saveManifest(manifestPath, manifest)

  try {
    for (const item of moves) {
      assertSafePath(item.source)
      assertSafePath(item.destination)

      if (!exists(item.source)) continue

      if (exists(item.destination)) {
        throw new Error(
          `Recovery destination already exists: ${item.destination}`
        )
      }

      ensureSafeDirectory(path.dirname(item.destination))

      assertSafePath(item.source)
      assertSafePath(item.destination)

      fs.renameSync(item.source, item.destination)

      if (
        exists(item.source) ||
        !exists(item.destination)
      ) {
        throw new Error(
          `Could not verify move: ${item.source}`
        )
      }
    }

    manifest.stage = 'quarantined'
    saveManifest(manifestPath, manifest)

    return {
      phone,
      pendingDir,
      manifest
    }
  } catch (error) {
    manifest.stage = 'recovery_required'
    manifest.error = String(error.message || error)

    try {
      saveManifest(manifestPath, manifest)
    } catch (saveError) {
      console.error(
        'Could not update recovery manifest:',
        saveError.message
      )
    }

    throw new Error(
      `Quarantine incomplete for +${phone}. Recovery data preserved: ${error.message}`
    )
  }
}

export function restorePhoneQuarantine(number) {
  const phone = validPhone(number)

  const {
    pendingDir,
    manifest
  } = readManifest(phone)

  if (
    !['preparing', 'recovery_required', 'quarantined'].includes(
      manifest.stage
    )
  ) {
    throw new Error('This recovery stage cannot be restored')
  }

  assertNoSymlinksInside(pendingDir)

  for (const item of [...manifest.moves].reverse()) {
    assertSafePath(item.source)
    assertSafePath(item.destination)

    const sourceExists = exists(item.source)
    const destinationExists = exists(item.destination)

    if (!destinationExists) continue

    if (sourceExists) {
      throw new Error(
        `Cannot restore; original path already exists: ${item.source}`
      )
    }

    ensureSafeDirectory(path.dirname(item.source))

    assertSafePath(item.destination)
    fs.renameSync(item.destination, item.source)

    if (
      exists(item.destination) ||
      !exists(item.source)
    ) {
      throw new Error(
        `Could not verify restoration: ${item.source}`
      )
    }
  }

  assertNoSymlinksInside(pendingDir)

  fs.rmSync(pendingDir, {
    recursive: true,
    force: false
  })

  if (exists(pendingDir)) {
    throw new Error(
      'Recovery folder still exists after restoration'
    )
  }

  return true
}

export function finalizePhoneQuarantine(number, expectedOwnership) {
  const phone = validPhone(number)

  const {
    pendingDir,
    manifestPath,
    manifest
  } = readManifest(phone)

  if (
    !['quarantined', 'central_removed'].includes(
      manifest.stage
    )
  ) {
    throw new Error('Quarantine is not ready to finalize')
  }

  verifyOwnership(expectedOwnership, manifest.ownership)

  assertNoSymlinksInside(pendingDir)

  // Never delete quarantine while original phone files remain active.
  for (const item of manifest.moves) {
    assertSafePath(item.source)

    if (exists(item.source)) {
      throw new Error(
        `Cannot finalize: original phone data still exists at ${item.source}`
      )
    }
  }

  // Record central removal before deleting local quarantine.
  if (manifest.stage !== 'central_removed') {
    manifest.stage = 'central_removed'
    saveManifest(manifestPath, manifest)
  }

  assertSafePath(pendingDir)
  assertNoSymlinksInside(pendingDir)

  fs.rmSync(pendingDir, {
    recursive: true,
    force: false
  })

  if (exists(pendingDir)) {
    throw new Error(
      `Recovery data remains at ${pendingDir}`
    )
  }

  return true
}

