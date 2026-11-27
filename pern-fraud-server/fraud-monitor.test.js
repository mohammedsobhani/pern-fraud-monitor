import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { v4 as uuidv4 } from 'uuid';
import { app, processTransaction, pool } from './server.js';
import { signToken } from './auth.js';

const ACCOUNT_ID = '11111111-1111-1111-1111-111111111111';
const INITIAL_BALANCE = 5000000n; // $50,000.00 in minor units

let server;
let baseUrl;
let analystToken;
let adminToken;

function requestJson(method, path, { body, token, idempotencyKey } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);

    const url = new URL(path, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('PERN Fraud Monitor — ACID, Idempotency, RBAC & Audit Immutability', () => {
  before(async () => {
    analystToken = signToken({
      id: 'usr-analyst-1',
      email: 'analyst@bank.local',
      role: 'ANALYST',
    });
    adminToken = signToken({
      id: 'usr-admin-1',
      email: 'admin@bank.local',
      role: 'ADMIN',
    });

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE audit_logs, fraud_alerts, transactions RESTART IDENTITY');
    await pool.query(
      `UPDATE accounts
       SET balance_minor = $1, status = 'ACTIVE', home_country = 'US', updated_at = NOW()
       WHERE id = $2`,
      [INITIAL_BALANCE.toString(), ACCOUNT_ID]
    );
  });

  it('prevents concurrent over-drafts via SELECT ... FOR UPDATE row locking', async () => {
    const attempts = Array.from({ length: 5 }, (_, idx) =>
      processTransaction({
        idempotencyKey: `lock-race-${idx}-${uuidv4()}`,
        accountId: ACCOUNT_ID,
        amountMinor: 1500000,
        currency: 'USD',
        merchantCategory: 'GROCERY',
        countryCode: 'US',
      }).then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error })
      )
    );

    const results = await Promise.all(attempts);
    const succeeded = results.filter((r) => r.ok && r.value.transaction.status === 'APPROVED');
    const failed = results.filter((r) => !r.ok);

    assert.equal(succeeded.length, 3);
    assert.equal(failed.length, 2);
    for (const f of failed) {
      assert.match(f.error.message, /Insufficient funds/);
    }

    const { rows } = await pool.query('SELECT balance_minor FROM accounts WHERE id = $1', [
      ACCOUNT_ID,
    ]);
    assert.equal(BigInt(rows[0].balance_minor), 500000n);
  });

  it('deduplicates retries sharing the same Idempotency-Key without double-debiting', async () => {
    const key = `idem-${uuidv4()}`;
    const payload = {
      accountId: ACCOUNT_ID,
      amountMinor: 25000,
      currency: 'USD',
      merchantCategory: 'DINING',
      countryCode: 'US',
    };

    const first = await requestJson('POST', '/api/transactions', {
      body: payload,
      idempotencyKey: key,
    });
    const second = await requestJson('POST', '/api/transactions', {
      body: payload,
      idempotencyKey: key,
    });

    assert.equal(first.status, 201);
    assert.equal(first.body.duplicate, false);
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.transaction.id, first.body.transaction.id);

    const { rows } = await pool.query('SELECT balance_minor FROM accounts WHERE id = $1', [
      ACCOUNT_ID,
    ]);
    assert.equal(BigInt(rows[0].balance_minor), INITIAL_BALANCE - 25000n);

    const txCount = await pool.query('SELECT COUNT(*)::int AS cnt FROM transactions');
    assert.equal(txCount.rows[0].cnt, 1);
  });

  it('allows ANALYST to update alerts, blocks ANALYST from unfreezing, and allows ADMIN to unfreeze', async () => {
    const txRes = await requestJson('POST', '/api/transactions', {
      idempotencyKey: `crit-${uuidv4()}`,
      accountId: ACCOUNT_ID,
      amountMinor: 200000,
      currency: 'USD',
      merchantCategory: 'CRYPTO',
      countryCode: 'KY',
    });
    assert.equal(txRes.status, 201);
    assert.equal(txRes.body.transaction.status, 'HELD');
    assert.ok(txRes.body.alert);

    const alertId = txRes.body.alert.id;

    const analystPatch = await requestJson('PATCH', `/api/alerts/${alertId}`, {
      token: analystToken,
      body: { workflowState: 'INVESTIGATING' },
    });
    assert.equal(analystPatch.status, 200);
    assert.equal(analystPatch.body.workflow_state, 'INVESTIGATING');

    const analystUnfreeze = await requestJson('PATCH', `/api/alerts/${alertId}`, {
      token: analystToken,
      body: { workflowState: 'RESOLVED_FALSE_POSITIVE', unfreezeAccount: true },
    });
    assert.equal(analystUnfreeze.status, 403);

    const stillFrozen = await pool.query('SELECT status FROM accounts WHERE id = $1', [ACCOUNT_ID]);
    assert.equal(stillFrozen.rows[0].status, 'FROZEN');

    const adminUnfreeze = await requestJson('PATCH', `/api/alerts/${alertId}`, {
      token: adminToken,
      body: { workflowState: 'RESOLVED_FALSE_POSITIVE', unfreezeAccount: true },
    });
    assert.equal(adminUnfreeze.status, 200);
    assert.equal(adminUnfreeze.body.workflow_state, 'RESOLVED_FALSE_POSITIVE');

    const nowActive = await pool.query('SELECT status FROM accounts WHERE id = $1', [ACCOUNT_ID]);
    assert.equal(nowActive.rows[0].status, 'ACTIVE');

    const auditRes = await requestJson('GET', '/api/audit-logs', { token: analystToken });
    assert.equal(auditRes.status, 200);
    const actions = auditRes.body.map((l) => l.action);
    assert.ok(actions.includes('ACCOUNT_AUTO_FROZEN'));
    assert.ok(actions.includes('ALERT_STATE_CHANGED'));
    assert.ok(actions.includes('ACCOUNT_UNFROZEN'));
  });

  it('enforces append-only immutability on audit_logs by rejecting UPDATE and DELETE', async () => {
    const txRes = await requestJson('POST', '/api/transactions', {
      idempotencyKey: `audit-imm-${uuidv4()}`,
      accountId: ACCOUNT_ID,
      amountMinor: 250000,
      currency: 'USD',
      merchantCategory: 'CRYPTO',
      countryCode: 'KY',
    });
    assert.equal(txRes.status, 201);

    const { rows } = await pool.query('SELECT id, action FROM audit_logs LIMIT 1');
    assert.equal(rows.length, 1);
    const logId = rows[0].id;

    await assert.rejects(
      () =>
        pool.query("UPDATE audit_logs SET action = 'TAMPERED_ACTION' WHERE id = $1", [logId]),
      (err) => {
        assert.equal(err.code, '23001');
        assert.match(err.message, /audit_logs is append-only: UPDATE operations are prohibited/);
        return true;
      }
    );

    await assert.rejects(
      () => pool.query('DELETE FROM audit_logs WHERE id = $1', [logId]),
      (err) => {
        assert.equal(err.code, '23001');
        assert.match(err.message, /audit_logs is append-only: DELETE operations are prohibited/);
        return true;
      }
    );

    const verify = await pool.query('SELECT action FROM audit_logs WHERE id = $1', [logId]);
    assert.equal(verify.rows[0].action, rows[0].action);
  });
});