import express from 'express';
import crypto from 'node:crypto';

const router = express.Router();
const pendingPairs = new Map();
const requests = new Map();

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authenticate(req, res, next) {
  const expected = process.env.PAIR_API_KEY;

  if (!expected) {
    return res.status(503).json({
      ok: false,
      error: 'PairAPI is not configured'
    });
  }

  if (!safeEqual(req.get('x-pair-api-key'), expected)) {
    return res.status(401).json({
      ok: false,
      error: 'Unauthorized'
    });
  }

  // The trusted website backend must provide the authenticated user ID.
  if (!req.get('x-user-id')) {
    return res.status(400).json({
      ok: false,
      error: 'User identity is required'
    });
  }

  next();
}

router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'PairAPI' });
});

router.post('/request', authenticate, async (req, res) => {
  const raw = String(req.body?.number || '');

  if (!/^\+?[0-9\s()-]+$/.test(raw)) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid phone number'
    });
  }

  const number = raw.replace(/\D/g, '');

  if (number.length < 10 || number.length > 15) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid phone number length'
    });
  }

  const now = Date.now();
  const client = req.ip || 'unknown';
  const recent = (requests.get(client) || [])
    .filter(time => now - time < 60_000);

  if (recent.length >= 5) {
    return res.status(429).json({
      ok: false,
      error: 'Too many requests. Try again later.'
    });
  }

  recent.push(now);
  requests.set(client, recent);

  if (pendingPairs.has(number)) {
    return res.status(409).json({
      ok: false,
      error: 'A pairing request is already running for this number'
    });
  }

  if (typeof global.requestPairFromEngine !== 'function') {
    return res.status(503).json({
      ok: false,
      error: 'WhatsApp pairing engine is unavailable'
    });
  }

  pendingPairs.set(number, true);

  try {
    const code = await global.requestPairFromEngine(number);

    if (!code) {
      throw new Error('Pairing engine returned an empty code');
    }

    return res.json({
      ok: true,
      number,
      code: String(code),
      expiresInSeconds: 60
    });
  } catch (error) {
    console.error('[PairAPI]', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Could not generate a pairing code'
    });
  } finally {
    pendingPairs.delete(number);
  }
});

export function createPairRouter() {
  return router;
}
