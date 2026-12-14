import express from 'express';
import crypto from 'node:crypto';

import {
  registerServer,
  heartbeatServer,
  markServerOffline,
  claimNumber,
  renewNumber,
  releaseNumber
} from './store.js';

const router = express.Router();

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));

  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authenticateServer(req, res, next) {
  const expected = process.env.SERVER_API_KEY;
  const serverId = String(req.get('x-server-id') || '');

  if (!expected) {
    return res.status(503).json({
      ok: false,
      error: 'ServerAPI is not configured'
    });
  }

  if (!/^[a-zA-Z0-9_-]{3,50}$/.test(serverId)) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid server ID'
    });
  }

  if (!safeEqual(req.get('x-server-key'), expected)) {
    return res.status(401).json({
      ok: false,
      error: 'Unauthorized server'
    });
  }

  req.serverId = serverId;
  next();
}

function cleanNumber(value) {
  const number = String(value || '').replace(/\D/g, '');

  if (number.length < 10 || number.length > 15) {
    return null;
  }

  return number;
}

router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'ServerAPI' });
});

router.post('/register', authenticateServer, async (req, res) => {
  try {
    const server = await registerServer(req.serverId, {
      name: req.body?.name,
      panelType: req.body?.panelType,
      capacity: req.body?.capacity
    });

    res.json({ ok: true, server });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    res.status(500).json({
      ok: false,
      error: 'Registration failed'
    });
  }
});

router.post('/heartbeat', authenticateServer, async (req, res) => {
  try {
    const found = await heartbeatServer(req.serverId);

    if (!found) {
      return res.status(404).json({
        ok: false,
        error: 'Server is not registered'
      });
    }

    res.json({ ok: true, status: 'online' });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    res.status(500).json({
      ok: false,
      error: 'Heartbeat failed'
    });
  }
});

// Mark this server offline without deleting its registration.
router.post('/offline', authenticateServer, async (req, res) => {
  try {
    const found = await markServerOffline(req.serverId);

    if (!found) {
      return res.status(404).json({
        ok: false,
        error: 'Server is not registered'
      });
    }

    res.json({
      ok: true,
      status: 'offline'
    });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    res.status(500).json({
      ok: false,
      error: 'Offline update failed'
    });
  }
});

router.post('/assignments/claim', authenticateServer, async (req, res) => {
  const number = cleanNumber(req.body?.number);

  if (!number) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid number'
    });
  }

  try {
    const result = await claimNumber(
      number,
      req.serverId,
      90
    );

    if (!result.claimed) {
      return res.status(409).json({
        ok: false,
        error: 'This subbot is assigned to another server',
        assignment: result.assignment
      });
    }

    res.json({
      ok: true,
      assignment: result.assignment
    });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    res.status(500).json({
      ok: false,
      error: 'Claim failed'
    });
  }
});

router.post('/assignments/release', authenticateServer, async (req, res) => {
  const number = cleanNumber(req.body?.number);

  if (!number) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid number'
    });
  }

  try {
    const released = await releaseNumber(number, req.serverId);

    if (!released) {
      return res.status(409).json({
        ok: false,
        error: 'This server does not own the assignment'
      });
    }

    res.json({ ok: true, released: true });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    res.status(500).json({
      ok: false,
      error: 'Release failed'
    });
  }
});


// Renew a phone assignment using its current lease token.
router.post('/assignments/renew', authenticateServer, async (req, res) => {
  const number = cleanNumber(req.body?.number);
  const leaseToken = String(req.body?.leaseToken || '');

  const validUUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (!number || !validUUID.test(leaseToken)) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid number or lease token'
    });
  }

  try {
    const result = await renewNumber(
      number,
      req.serverId,
      leaseToken,
      90
    );

    if (!result.renewed) {
      return res.status(409).json({
        ok: false,
        error: 'Assignment expired or this server no longer owns it'
      });
    }

    return res.json({
      ok: true,
      renewed: true,
      assignment: result.assignment
    });
  } catch (error) {
    console.error('[ServerAPI]', error.message);
    return res.status(500).json({
      ok: false,
      error: 'Lease renewal failed'
    });
  }
});

export function createServerRouter() {
  return router;
}
