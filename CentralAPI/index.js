import 'dotenv/config';
import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { timingSafeEqual } from 'node:crypto'

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '32kb' }))

const PORT = Number(process.env.CENTRAL_PORT || 3100)
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  console.error('[CENTRAL API] Supabase configuration is missing')
  process.exit(1)
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SECRET_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  }
)


// EXPIRE OVERDUE WORKER TASKS
const TASK_CLEANUP_INTERVAL = 30000
let taskCleanupRunning = false

async function cleanupExpiredTasks() {
  if (taskCleanupRunning) return

  taskCleanupRunning = true

  try {
    const now = new Date().toISOString()

    const { data, error } = await supabase
      .from('worker_tasks')
      .update({
        status: 'expired',
        result: null,
        error_message: 'TASK_EXPIRED',
        updated_at: now
      })
      .in('status', ['queued', 'claimed', 'running'])
      .lte('expires_at', now)
      .select('id')

    if (error) throw error

    if (data?.length) {
      console.log(`[CENTRAL API] Expired ${data.length} task(s)`)
    }
  } catch (error) {
    console.error(
      '[CENTRAL API] Task expiry cleanup failed:',
      error.message
    )
  } finally {
    taskCleanupRunning = false
  }
}

const taskCleanupTimer = setInterval(
  () => void cleanupExpiredTasks(),
  TASK_CLEANUP_INTERVAL
)

taskCleanupTimer.unref?.()
void cleanupExpiredTasks()

function parseKeyMap(name) {
  try {
    const value = JSON.parse(process.env[name] || '{}')

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected a JSON object')
    }

    return value
  } catch {
    console.error(`[CENTRAL API] Invalid ${name} configuration`)
    process.exit(1)
  }
}

const WORKER_KEYS = parseKeyMap('CENTRAL_WORKER_KEYS')
const SERVICE_KEYS = parseKeyMap('CENTRAL_SERVICE_KEYS')

function getBearerToken(req) {
  const match = (req.headers.authorization || '')
    .match(/^Bearer ([^\s]+)$/)

  return match?.[1] || null
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false
  }

  const left = Buffer.from(a)
  const right = Buffer.from(b)

  return left.length === right.length &&
    timingSafeEqual(left, right)
}

function authenticateKeyMap(keyMap) {
  return (req, res, next) => {
    const token = getBearerToken(req)

    if (!token) {
      return res.status(401).json({
        ok: false,
        error: 'UNAUTHORIZED'
      })
    }

    const entry = Object.entries(keyMap).find(
      ([, secret]) => safeEqual(token, secret)
    )

    if (!entry) {
      return res.status(401).json({
        ok: false,
        error: 'UNAUTHORIZED'
      })
    }

    req.authenticatedId = entry[0]
    next()
  }
}

const requireWorker = authenticateKeyMap(WORKER_KEYS)
const requireService = authenticateKeyMap(SERVICE_KEYS)

function isValidPhone(phone) {
  return typeof phone === 'string' &&
    /^[0-9]{8,15}$/.test(phone)
}

function isValidId(id) {
  return typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= 128
}

function isValidTaskId(id) {
  return typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
}

function sendDatabaseError(res, error) {
  console.error('[CENTRAL API] Database operation failed:', error.message)

  return res.status(500).json({
    ok: false,
    error: 'DATABASE_OPERATION_FAILED'
  })
}

// --------------------------------------------------
// PUBLIC HEALTH
// --------------------------------------------------

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'STORM CENTRAL API',
    status: 'online'
  })
})

// --------------------------------------------------
// SERVICE AUTHENTICATION
// --------------------------------------------------

app.get('/internal/check', requireService, (req, res) => {
  res.json({
    ok: true,
    service: 'STORM CENTRAL API',
    authenticatedService: req.authenticatedId
  })
})

// --------------------------------------------------
// WORKER IDENTITY AND HEARTBEAT
// --------------------------------------------------

app.get('/worker/identity', requireWorker, (req, res) => {
  res.json({
    ok: true,
    workerId: req.authenticatedId
  })
})

app.post('/worker/heartbeat', requireWorker, async (req, res) => {
  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('server_registry')
    .update({
      last_heartbeat: now,
      updated_at: now
    })
    .eq('server_id', req.authenticatedId)
    .select('server_id')
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  if (!data) {
    return res.status(404).json({
      ok: false,
      error: 'WORKER_NOT_REGISTERED'
    })
  }

  res.json({
    ok: true,
    workerId: req.authenticatedId,
    heartbeat: 'received'
  })
})

// WORKER: REPORT ACTUAL READINESS
app.post('/worker/readiness', requireWorker, async (req, res) => {
  const ready = req.body?.ready

  if (typeof ready !== 'boolean') {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_READINESS'
    })
  }

  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('server_registry')
    .update({
      status: ready ? 'ready' : 'starting',
      last_heartbeat: now,
      updated_at: now
    })
    .eq('server_id', req.authenticatedId)
    .select('server_id')
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  if (!data) {
    return res.status(404).json({
      ok: false,
      error: 'WORKER_NOT_REGISTERED'
    })
  }

  res.json({
    ok: true,
    workerId: req.authenticatedId,
    status: ready ? 'ready' : 'starting'
  })
})

// --------------------------------------------------
// SERVICE: CREATE A TASK
// --------------------------------------------------

// SERVICE: LIST ONLY PHONES OWNED BY THE REQUESTING USER
app.get('/service/phones', requireService, async (req, res) => {
  const requesterType = req.authenticatedId
  const requesterId = req.query.requester_id

  if (!['telegram', 'pair_server'].includes(requesterType)) {
    return res.status(403).json({
      ok: false,
      error: 'SERVICE_NOT_ALLOWED'
    })
  }

  if (!isValidId(requesterId)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_REQUESTER_ID'
    })
  }

  const ownerType = requesterType === 'telegram'
    ? 'telegram'
    : 'web'

  const { data, error } = await supabase
    .from('phone_registry')
    .select('phone, state')
    .eq('owner_type', ownerType)
    .eq('owner_id', String(requesterId))
    .order('phone', { ascending: true })

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    phones: (data || []).map(item => ({
      phone: item.phone,
      state: item.state
    }))
  })
})

app.post('/service/tasks', requireService, async (req, res) => {
  const requesterType = req.authenticatedId

  if (!['telegram', 'pair_server'].includes(requesterType)) {
    return res.status(403).json({
      ok: false,
      error: 'SERVICE_NOT_ALLOWED'
    })
  }

  const {
    task_type,
    phone,
    requester_id,
    payload = {}
  } = req.body || {}

  const allowedTasks = [
    'pair',
    'session_info',
    'disconnect'
  ]

  if (!allowedTasks.includes(task_type)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TASK_TYPE'
    })
  }

  if (!isValidPhone(phone)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_PHONE'
    })
  }

  if (!isValidId(requester_id)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_REQUESTER_ID'
    })
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_PAYLOAD'
    })
  }

  if (Buffer.byteLength(JSON.stringify(payload)) > 16000) {
    return res.status(413).json({
      ok: false,
      error: 'PAYLOAD_TOO_LARGE'
    })
  }

  // Telegram ownership is stored as "telegram".
  // Pair Server ownership is stored as "web".
  const ownerType = requesterType === 'telegram'
    ? 'telegram'
    : 'web'

  const { data: owner, error: ownerError } = await supabase
    .from('phone_registry')
    .select('owner_type, owner_id, server_id, state')
    .eq('phone', phone)
    .maybeSingle()

  if (ownerError) return sendDatabaseError(res, ownerError)

  if (owner) {
    if (
      owner.owner_type !== ownerType ||
      owner.owner_id !== requester_id
    ) {
      return res.status(403).json({
        ok: false,
        error: 'PHONE_OWNED_BY_ANOTHER_USER'
      })
    }

    if (!owner.server_id) {
      return res.status(503).json({
        ok: false,
        error: 'PHONE_WORKER_NOT_ASSIGNED'
      })
    }
  } else if (task_type !== 'pair') {
    return res.status(404).json({
      ok: false,
      error: 'PHONE_NOT_REGISTERED'
    })
  }

  let assignedServerId = owner?.server_id || null

  // New pairing requests are routed to a recently
  // active worker. Existing phones stay with their owner worker.
  if (!assignedServerId) {
    const cutoff = new Date(Date.now() - 90000).toISOString()

    const { data: worker, error: workerError } = await supabase
      .from('server_registry')
      .select('server_id')
      .eq('status', 'ready')
      .gte('last_heartbeat', cutoff)
      .order('last_heartbeat', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (workerError) return sendDatabaseError(res, workerError)

    if (!worker) {
      return res.status(503).json({
        ok: false,
        error: 'NO_AVAILABLE_WHATSAPP_WORKER'
      })
    }

    assignedServerId = worker.server_id
  }

  const expiresAt = new Date(Date.now() + 180000).toISOString()

  const { data: task, error: taskError } = await supabase
    .from('worker_tasks')
    .insert({
      task_type,
      phone,
      requester_type: requesterType,
      requester_id,
      assigned_server_id: assignedServerId,
      status: 'queued',
      payload,
      expires_at: expiresAt
    })
    .select('id, task_type, phone, status, expires_at')
    .single()

  if (taskError) return sendDatabaseError(res, taskError)

  res.status(201).json({
    ok: true,
    task
  })
})

// --------------------------------------------------
// SERVICE: CHECK AND CONSUME TASK RESULT
// --------------------------------------------------

app.get('/service/tasks/:id', requireService, async (req, res) => {
  const requesterType = req.authenticatedId
  const requesterId = req.query.requester_id
  const taskId = req.params.id

  if (!['telegram', 'pair_server'].includes(requesterType)) {
    return res.status(403).json({
      ok: false,
      error: 'SERVICE_NOT_ALLOWED'
    })
  }

  if (!isValidTaskId(taskId) || !isValidId(requesterId)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TASK_OR_REQUESTER_ID'
    })
  }

  const { data, error } = await supabase.rpc(
    'consume_worker_task_result',
    {
      p_task_id: taskId,
      p_requester_type: requesterType,
      p_requester_id: requesterId
    }
  )

  if (error) return sendDatabaseError(res, error)

  if (!data?.found) {
    return res.status(404).json({
      ok: false,
      error: 'TASK_NOT_FOUND'
    })
  }

  res.json({
    ok: true,
    ...data
  })
})

// --------------------------------------------------
// WORKER: CLAIM NEXT ASSIGNED TASK
// --------------------------------------------------

app.post('/worker/tasks/claim', requireWorker, async (req, res) => {
  const { data, error } = await supabase.rpc(
    'claim_worker_task',
    {
      p_server_id: req.authenticatedId
    }
  )

  if (error) return sendDatabaseError(res, error)

  const task = Array.isArray(data) ? data[0] : null

  if (!task) {
    return res.json({
      ok: true,
      task: null
    })
  }

  res.json({
    ok: true,
    task: {
      id: task.id,
      task_type: task.task_type,
      phone: task.phone,
      requester_type: task.requester_type,
      requester_id: task.requester_id,
      payload: task.payload,
      expires_at: task.expires_at
    }
  })
})

// --------------------------------------------------
// WORKER: MARK TASK AS RUNNING
// --------------------------------------------------

app.post('/worker/tasks/:id/running', requireWorker, async (req, res) => {
  const taskId = req.params.id

  if (!isValidTaskId(taskId)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TASK_ID'
    })
  }

  const { data, error } = await supabase
    .from('worker_tasks')
    .update({
      status: 'running',
      updated_at: new Date().toISOString()
    })
    .eq('id', taskId)
    .eq('assigned_server_id', req.authenticatedId)
    .eq('status', 'claimed')
    .gt('expires_at', new Date().toISOString())
    .select('id')
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  if (!data) {
    return res.status(409).json({
      ok: false,
      error: 'TASK_NOT_CLAIMED_OR_EXPIRED'
    })
  }

  res.json({
    ok: true,
    taskId,
    status: 'running'
  })
})

// --------------------------------------------------
// WORKER: COMPLETE TASK
// --------------------------------------------------

app.post('/worker/tasks/:id/complete', requireWorker, async (req, res) => {
  const taskId = req.params.id
  const result = req.body?.result

  if (!isValidTaskId(taskId)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TASK_ID'
    })
  }

  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_RESULT'
    })
  }

  const now = new Date().toISOString()

  const { data: task, error: taskError } = await supabase
    .from('worker_tasks')
    .select('task_type')
    .eq('id', taskId)
    .eq('assigned_server_id', req.authenticatedId)
    .in('status', ['claimed', 'running'])
    .gt('expires_at', now)
    .maybeSingle()

  if (taskError) return sendDatabaseError(res, taskError)

  if (!task) {
    return res.status(409).json({
      ok: false,
      error: 'TASK_NOT_ACTIVE_OR_EXPIRED'
    })
  }

  const keys = Object.keys(result)

  if (task.task_type === 'pair') {
    const code = result.pairing_code

    if (
      keys.length !== 1 ||
      keys[0] !== 'pairing_code' ||
      typeof code !== 'string' ||
      !/^[A-Z0-9-]{4,32}$/i.test(code)
    ) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_PAIRING_RESULT'
      })
    }
  } else if (task.task_type === 'session_info') {
    const allowed = ['exists', 'connected', 'registered', 'status', 'reason']

    if (
      keys.some(key => !allowed.includes(key)) ||
      typeof result.exists !== 'boolean' ||
      typeof result.connected !== 'boolean' ||
      typeof result.registered !== 'boolean' ||
      (result.status !== undefined &&
        (typeof result.status !== 'string' || result.status.length > 40)) ||
      (result.reason !== undefined &&
        result.reason !== null &&
        (typeof result.reason !== 'string' || result.reason.length > 160))
    ) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_SESSION_INFO_RESULT'
      })
    }
  } else if (task.task_type === 'disconnect') {
    if (
      keys.length !== 1 ||
      keys[0] !== 'disconnected' ||
      result.disconnected !== true
    ) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_DISCONNECT_RESULT'
      })
    }
  } else {
    return res.status(400).json({
      ok: false,
      error: 'TASK_TYPE_NOT_ENABLED'
    })
  }

  const { data, error } = await supabase
    .from('worker_tasks')
    .update({
      status: 'completed',
      result,
      error_message: null,
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq('id', taskId)
    .eq('assigned_server_id', req.authenticatedId)
    .in('status', ['claimed', 'running'])
    .gt('expires_at', new Date().toISOString())
    .select('id')
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  if (!data) {
    return res.status(409).json({
      ok: false,
      error: 'TASK_NOT_ACTIVE_OR_EXPIRED'
    })
  }

  res.json({
    ok: true,
    taskId,
    status: 'completed'
  })
})

// WORKER: FAIL TASK
// --------------------------------------------------

app.post('/worker/tasks/:id/fail', requireWorker, async (req, res) => {
  const taskId = req.params.id
  const message = req.body?.error_message

  if (!isValidTaskId(taskId)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_TASK_ID'
    })
  }

  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_ERROR_MESSAGE'
    })
  }

  const { data, error } = await supabase
    .from('worker_tasks')
    .update({
      status: 'failed',
      result: null,
      error_message: message.trim().slice(0, 300),
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    })
    .eq('id', taskId)
    .eq('assigned_server_id', req.authenticatedId)
    .in('status', ['claimed', 'running'])
    .gt('expires_at', new Date().toISOString())
    .select('id')
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  if (!data) {
    return res.status(409).json({
      ok: false,
      error: 'TASK_NOT_ACTIVE_OR_EXPIRED'
    })
  }

  res.json({
    ok: true,
    taskId,
    status: 'failed'
  })
})

// --------------------------------------------------

// --------------------------------------------------
// WORKER: PHONE LEASE AND OWNERSHIP
// --------------------------------------------------

function isValidLeaseToken(token) {
  return typeof token === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)
}

function validLeaseSeconds(value) {
  return Number.isInteger(value) && value >= 10 && value <= 600
}

// CLAIM PHONE LEASE
app.post('/worker/leases/claim', requireWorker, async (req, res) => {
  const { phone, lease_seconds = 90 } = req.body || {}

  if (!isValidPhone(phone) || !validLeaseSeconds(lease_seconds)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_PHONE_OR_LEASE_DURATION'
    })
  }

  const { data, error } = await supabase.rpc(
    'claim_phone_assignment',
    {
      p_phone: phone,
      p_server_id: req.authenticatedId,
      p_lease_seconds: lease_seconds
    }
  )

  if (error) return sendDatabaseError(res, error)

  if (!data || typeof data.claimed !== 'boolean') {
    return res.status(502).json({
      ok: false,
      error: 'INVALID_LEASE_RESPONSE'
    })
  }

  res.json({
    ok: true,
    claimed: data.claimed,
    assignment: data.assignment || null
  })
})

// RENEW PHONE LEASE
app.post('/worker/leases/renew', requireWorker, async (req, res) => {
  const { phone, lease_token, lease_seconds = 90 } = req.body || {}

  if (
    !isValidPhone(phone) ||
    !isValidLeaseToken(lease_token) ||
    !validLeaseSeconds(lease_seconds)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_LEASE_DETAILS'
    })
  }

  const { data, error } = await supabase.rpc(
    'renew_phone_assignment',
    {
      p_phone: phone,
      p_server_id: req.authenticatedId,
      p_lease_token: lease_token,
      p_lease_seconds: lease_seconds
    }
  )

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    renewed: data?.renewed === true,
    assignment: data?.assignment || null
  })
})

// RELEASE PHONE LEASE
app.post('/worker/leases/release', requireWorker, async (req, res) => {
  const { phone, lease_token } = req.body || {}

  if (!isValidPhone(phone) || !isValidLeaseToken(lease_token)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_LEASE_DETAILS'
    })
  }

  const { data, error } = await supabase.rpc(
    'release_phone_assignment',
    {
      p_phone: phone,
      p_server_id: req.authenticatedId,
      p_lease_token: lease_token
    }
  )

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    released: data === true
  })
})

// REGISTER PHONE OWNER AFTER SUCCESSFUL CONNECTION
app.post('/worker/phones/owner/register', requireWorker, async (req, res) => {
  const {
    phone,
    owner_type,
    owner_id,
    lease_token
  } = req.body || {}

  if (
    !isValidPhone(phone) ||
    !['telegram', 'web'].includes(owner_type) ||
    !isValidId(owner_id) ||
    !isValidLeaseToken(lease_token)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_OWNER_DETAILS'
    })
  }

  const { data, error } = await supabase.rpc(
    'register_phone_owner',
    {
      p_phone: phone,
      p_owner_type: owner_type,
      p_owner_id: owner_id,
      p_server_id: req.authenticatedId,
      p_lease_token: lease_token
    }
  )

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    registered: data === true
  })
})

// READ PHONE OWNER — WORKER AUTHENTICATION REQUIRED
app.get('/worker/phones/:phone/owner', requireWorker, async (req, res) => {
  const phone = req.params.phone

  if (!isValidPhone(phone)) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_PHONE'
    })
  }

  const { data, error } = await supabase
    .from('phone_registry')
    .select('owner_type, owner_id, server_id, lease_token, state')
    .eq('phone', phone)
    .maybeSingle()

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    owner: data || null
  })
})

// UPDATE PHONE STATUS
app.post('/worker/phones/state', requireWorker, async (req, res) => {
  const { phone, lease_token, state } = req.body || {}

  const allowedStates = [
    'pairing',
    'online',
    'offline',
    'logged_out',
    'interrupted'
  ]

  if (
    !isValidPhone(phone) ||
    !isValidLeaseToken(lease_token) ||
    !allowedStates.includes(state)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_PHONE_STATE_DETAILS'
    })
  }

  const { data, error } = await supabase.rpc(
    'update_phone_state',
    {
      p_phone: phone,
      p_server_id: req.authenticatedId,
      p_lease_token: lease_token,
      p_state: state
    }
  )

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    updated: data === true
  })
})

// PERMANENT DISCONNECT DATABASE OPERATION
// Do not call this directly from Telegram.
// The worker must first complete its safe local quarantine process.
app.post('/worker/phones/permanent-disconnect', requireWorker, async (req, res) => {
  const {
    phone,
    owner_type,
    owner_id,
    lease_token
  } = req.body || {}

  if (
    !isValidPhone(phone) ||
    !['telegram', 'web'].includes(owner_type) ||
    !isValidId(owner_id) ||
    !isValidLeaseToken(lease_token)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'INVALID_DISCONNECT_DETAILS'
    })
  }

  const { data, error } = await supabase.rpc(
    'permanently_disconnect_phone',
    {
      p_phone: phone,
      p_owner_type: owner_type,
      p_owner_id: owner_id,
      p_server_id: req.authenticatedId,
      p_lease_token: lease_token
    }
  )

  if (error) return sendDatabaseError(res, error)

  res.json({
    ok: true,
    disconnected: data === true
  })
})

// ERROR HANDLING
// --------------------------------------------------

app.use((err, req, res, next) => {
  console.error('[CENTRAL API] Request error:', err.message)

  res.status(500).json({
    ok: false,
    error: 'INTERNAL_SERVER_ERROR'
  })
})

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[CENTRAL API] Listening on port ${PORT}`)
})
