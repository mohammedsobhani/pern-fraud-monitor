import http from 'http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import dotenv from 'dotenv';
import { pool, evaluateRisk } from './riskEngine.js';
import {
  authenticateUser,
  signToken,
  verifyToken,
  requireAuth,
  requireRole,
} from './auth.js';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Authenticate WebSocket clients via ?token=<JWT>
wss.on('connection', (ws, req) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    const claims = verifyToken(token);
    ws.user = claims;
  } catch {
    ws.close(4001, 'Unauthorized');
  }
});

function broadcast(event, payload) {
  const message = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    payload,
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(message);
    }
  }
}

export async function processTransaction(txInput) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Idempotency guard against duplicate retries
    if (txInput.idempotencyKey) {
      const existing = await client.query(
        'SELECT * FROM transactions WHERE idempotency_key = $1',
        [txInput.idempotencyKey]
      );
      if (existing.rows.length > 0) {
        await client.query('COMMIT');
        return { duplicate: true, transaction: existing.rows[0] };
      }
    }

    // 2. Lock account row to serialize concurrent balance & velocity checks
    const accRes = await client.query(
      'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
      [txInput.accountId]
    );
    if (accRes.rows.length === 0) {
      throw Object.assign(new Error('Account not found'), { status: 404 });
    }
    const account = accRes.rows[0];

    if (account.status !== 'ACTIVE') {
      throw Object.assign(new Error(`Account is ${account.status}`), { status: 403 });
    }
    if (BigInt(account.balance_minor) < BigInt(txInput.amountMinor)) {
      throw Object.assign(new Error('Insufficient funds'), { status: 422 });
    }

    // 3. Evaluate risk inside the transaction boundary
    const risk = await evaluateRisk(client, account, txInput);

    // 4. Hold high/critical transactions; debit balance only when APPROVED
    const txStatus = risk.score >= 65 ? 'HELD' : 'APPROVED';
    const txId = uuidv4();

    if (txStatus === 'APPROVED') {
      await client.query(
        'UPDATE accounts SET balance_minor = balance_minor - $1, updated_at = NOW() WHERE id = $2',
        [txInput.amountMinor, account.id]
      );
    }

    const txInsert = await client.query(
      `INSERT INTO transactions
         (id, idempotency_key, account_id, amount_minor, currency, merchant_category, country_code, status, risk_score)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        txId,
        txInput.idempotencyKey || null,
        account.id,
        txInput.amountMinor,
        txInput.currency || account.currency,
        txInput.merchantCategory,
        txInput.countryCode,
        txStatus,
        risk.score,
      ]
    );
    const transaction = txInsert.rows[0];

    // 5. Create alert & auto-freeze account on CRITICAL risk
    let alert = null;
    if (risk.score >= 40) {
      const alertId = uuidv4();
      const workflowState = risk.score >= 85 ? 'ESCALATED' : 'OPEN';

      const alertInsert = await client.query(
        `INSERT INTO fraud_alerts (id, transaction_id, reasons, severity, workflow_state)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         RETURNING *`,
        [alertId, txId, JSON.stringify(risk.reasons), risk.severity, workflowState]
      );
      alert = alertInsert.rows[0];

      if (risk.severity === 'CRITICAL') {
        await client.query(
          "UPDATE accounts SET status = 'FROZEN', updated_at = NOW() WHERE id = $1",
          [account.id]
        );
        await client.query(
          `INSERT INTO audit_logs (actor_type, actor_id, action, entity_type, entity_id, metadata)
           VALUES ('SYSTEM', 'risk-engine', 'ACCOUNT_AUTO_FROZEN', 'ACCOUNT', $1, $2::jsonb)`,
          [account.id, JSON.stringify({ transactionId: txId, riskScore: risk.score })]
        );
      }
    }

    await client.query('COMMIT');

    // 6. Broadcast only AFTER ACID commit succeeds
    broadcast('transaction.created', transaction);
    if (alert) {
      broadcast('alert.created', { alert, transaction });
    }

    return { duplicate: false, transaction, alert };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Auth login endpoint
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = authenticateUser(email, password);
  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  return res.json({
    token: signToken(user),
    user: { id: user.id, email: user.email, role: user.role },
  });
});

// Initial dashboard state hydration
app.get('/api/bootstrap', requireAuth, async (_req, res) => {
  const [txs, alerts, logs] = await Promise.all([
    pool.query('SELECT * FROM transactions ORDER BY occurred_at DESC LIMIT 40'),
    pool.query(`
      SELECT a.*, row_to_json(t.*) AS transaction
      FROM fraud_alerts a
      JOIN transactions t ON t.id = a.transaction_id
      ORDER BY a.created_at DESC LIMIT 30
    `),
    pool.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 40'),
  ]);
  res.json({
    transactions: txs.rows,
    alerts: alerts.rows,
    auditLogs: logs.rows,
  });
});

// Transaction ingestion endpoint
app.post('/api/transactions', async (req, res) => {
  try {
    const result = await processTransaction({
      idempotencyKey: req.header('Idempotency-Key'),
      accountId: req.body.accountId,
      amountMinor: req.body.amountMinor,
      currency: req.body.currency,
      merchantCategory: req.body.merchantCategory,
      countryCode: req.body.countryCode,
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// Alert disposition endpoint (ANALYST or ADMIN; only ADMIN can unfreeze)
app.patch(
  '/api/alerts/:id',
  requireAuth,
  requireRole('ANALYST', 'ADMIN'),
  async (req, res) => {
    const { workflowState, unfreezeAccount = false } = req.body;
    if (unfreezeAccount && req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Only ADMIN can unfreeze accounts' });
    }

    const actorId = req.user.email;
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const alertRes = await client.query(
        `UPDATE fraud_alerts
         SET workflow_state = $1, assigned_to = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [workflowState, actorId, req.params.id]
      );
      if (alertRes.rows.length === 0) {
        throw Object.assign(new Error('Alert not found'), { status: 404 });
      }
      const alert = alertRes.rows[0];

      await client.query(
        `INSERT INTO audit_logs (actor_type, actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'ALERT_STATE_CHANGED', 'FRAUD_ALERT', $3, $4::jsonb)`,
        [req.user.role, actorId, alert.id, JSON.stringify({ workflowState, unfreezeAccount })]
      );

      if (unfreezeAccount && workflowState === 'RESOLVED_FALSE_POSITIVE') {
        await client.query(
          `UPDATE accounts SET status = 'ACTIVE', updated_at = NOW()
           WHERE id = (SELECT account_id FROM transactions WHERE id = $1)`,
          [alert.transaction_id]
        );
        await client.query(
          `INSERT INTO audit_logs (actor_type, actor_id, action, entity_type, entity_id, metadata)
           VALUES ('ADMIN', $1, 'ACCOUNT_UNFROZEN', 'FRAUD_ALERT', $2, $3::jsonb)`,
          [actorId, alert.id, JSON.stringify({ transactionId: alert.transaction_id })]
        );
      }

      await client.query('COMMIT');
      broadcast('alert.updated', alert);
      res.json(alert);
    } catch (err) {
      await client.query('ROLLBACK');
      res.status(err.status || 500).json({ error: err.message });
    } finally {
      client.release();
    }
  }
);

// Audit logs endpoint
app.get('/api/audit-logs', requireAuth, async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50');
  res.json(rows);
});

// Configurable live transaction simulator
function startSimulator() {
  const accounts = [
    { id: '11111111-1111-1111-1111-111111111111', home: 'US' },
    { id: '22222222-2222-2222-2222-222222222222', home: 'GB' },
    { id: '33333333-3333-3333-3333-333333333333', home: 'SG' },
  ];
  const normalMccs = ['GROCERY', 'DINING', 'TRANSIT', 'RETAIL'];
  const riskyMccs = ['CRYPTO', 'WIRE_TRANSFER', 'GAMBLING'];
  const foreignCountries = ['NG', 'RU', 'BR', 'KY'];

  setInterval(async () => {
    const acc = accounts[Math.floor(Math.random() * accounts.length)];
    const injectAnomaly = Math.random() < 0.25;

    const payload = {
      idempotencyKey: uuidv4(),
      accountId: acc.id,
      amountMinor: injectAnomaly
        ? Math.floor(65000 + Math.random() * 150000)
        : Math.floor(1500 + Math.random() * 12000),
      currency: 'USD',
      merchantCategory: injectAnomaly
        ? riskyMccs[Math.floor(Math.random() * riskyMccs.length)]
        : normalMccs[Math.floor(Math.random() * normalMccs.length)],
      countryCode: injectAnomaly
        ? foreignCountries[Math.floor(Math.random() * foreignCountries.length)]
        : acc.home,
    };

    try {
      const res = await processTransaction(payload);
      console.log(
        `[SIM] tx=${res.transaction.id.slice(0, 8)} status=${res.transaction.status} score=${res.transaction.risk_score}`
      );
    } catch (err) {
      console.log(`[SIM SKIP] ${err.message}`);
    }
  }, Number(process.env.SIMULATOR_INTERVAL_MS || 2000));
}

export { app, pool };

const PORT = Number(process.env.PORT || 4000);
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`Fraud Monitor API & WS listening on http://localhost:${PORT}`);
    if (process.env.SIMULATOR_ENABLED === 'true') {
      startSimulator();
    }
  });
}
