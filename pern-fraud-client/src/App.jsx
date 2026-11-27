import React, { useState } from 'react';
import { ShieldAlert, Activity, CheckCircle2, Lock, Radio, LogOut } from 'lucide-react';
import { useFraudStream } from './hooks/useFraudStream';
import { RiskCharts } from './components/RiskCharts';

const SEVERITY_BADGE = {
  LOW: { bg: '#0c4a6e', color: '#7dd3fc' },
  MEDIUM: { bg: '#713f12', color: '#fde047' },
  HIGH: { bg: '#7c2d12', color: '#fdba74' },
  CRITICAL: { bg: '#881337', color: '#fda4af' },
};

export default function App() {
  const [auth, setAuth] = useState(() => {
    const saved = sessionStorage.getItem('fraud_auth');
    return saved ? JSON.parse(saved) : null;
  });
  const [email, setEmail] = useState('analyst@bank.local');
  const [password, setPassword] = useState('Password123!');
  const [authError, setAuthError] = useState('');
  const [severityFilter, setSeverityFilter] = useState('ALL');
  const [busyId, setBusyId] = useState(null);

  const { connected, transactions, alerts, auditLogs, updateAlertState } = useFraudStream(
    auth?.token || null
  );

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await fetch('http://localhost:4000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Invalid credentials');
        return;
      }
      sessionStorage.setItem('fraud_auth', JSON.stringify(data));
      setAuth(data);
    } catch {
      setAuthError('Unable to reach authentication server');
    }
  }

  function handleLogout() {
    sessionStorage.removeItem('fraud_auth');
    setAuth(null);
  }

  if (!auth) {
    return (
      <div style={styles.loginPage}>
        <form onSubmit={handleLogin} style={styles.loginCard}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
            <ShieldAlert size={22} color="#f43f5e" />
            <h1 style={{ margin: 0, fontSize: '18px' }}>Fraud Monitor Sign In</h1>
          </div>
          <p style={styles.muted}>
            Use <code>analyst@bank.local</code> or <code>admin@bank.local</code> (
            <code>Password123!</code>)
          </p>

          <label style={styles.label}>Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={styles.input}
            required
          />

          <label style={styles.label}>Password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={styles.input}
            required
          />

          {authError && <p style={{ color: '#fda4af', fontSize: '12px' }}>{authError}</p>}

          <button type="submit" style={styles.btnPrimary}>
            Sign In
          </button>
        </form>
      </div>
    );
  }

  const openAlerts = alerts.filter((a) =>
    ['OPEN', 'INVESTIGATING', 'ESCALATED'].includes(a.workflow_state)
  );
  const heldCount = transactions.filter((t) => t.status === 'HELD').length;
  const filteredAlerts =
    severityFilter === 'ALL'
      ? alerts
      : alerts.filter((a) => a.severity === severityFilter);

  async function handleAction(alertId, workflowState, unfreezeAccount = false) {
    setBusyId(alertId);
    try {
      await updateAlertState(alertId, workflowState, unfreezeAccount);
    } catch (err) {
      alert(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={styles.page}>
      <header style={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <ShieldAlert size={24} color="#f43f5e" />
          <h1 style={{ margin: 0, fontSize: '20px' }}>PERN Fraud & Anomaly Audit Console</h1>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={styles.roleTag}>
            {auth.user.email} ({auth.user.role})
          </span>
          <div style={styles.wsPill(connected)}>
            <Radio size={14} />
            <span>{connected ? 'LIVE STREAM CONNECTED' : 'RECONNECTING...'}</span>
          </div>
          <button onClick={handleLogout} style={styles.btnSecondary} title="Sign out">
            <LogOut size={14} />
          </button>
        </div>
      </header>

      <section style={styles.kpiGrid}>
        <KpiCard
          icon={<Activity size={18} color="#38bdf8" />}
          label="Buffered Transactions"
          value={transactions.length}
        />
        <KpiCard
          icon={<ShieldAlert size={18} color="#f43f5e" />}
          label="Active Alerts"
          value={openAlerts.length}
        />
        <KpiCard
          icon={<Lock size={18} color="#fb923c" />}
          label="Held Transactions"
          value={heldCount}
        />
        <KpiCard
          icon={<CheckCircle2 size={18} color="#4ade80" />}
          label="Audit Entries"
          value={auditLogs.length}
        />
      </section>

      <RiskCharts transactions={transactions} alerts={alerts} />

      <div style={styles.mainSplit}>
        <section style={styles.panel}>
          <div style={styles.panelHeader}>
            <h2 style={styles.panelTitle}>Alert Escalation Queue</h2>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              style={styles.select}
            >
              <option value="ALL">All Severities</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
            </select>
          </div>

          <div style={styles.scrollArea}>
            {filteredAlerts.length === 0 && (
              <p style={styles.muted}>No alerts matching current filter.</p>
            )}
            {filteredAlerts.map((item) => {
              const badge = SEVERITY_BADGE[item.severity] || SEVERITY_BADGE.LOW;
              const reasons = Array.isArray(item.reasons) ? item.reasons : [];
              return (
                <div key={item.id} style={styles.alertCard}>
                  <div style={styles.alertTop}>
                    <span style={{ ...styles.badge, background: badge.bg, color: badge.color }}>
                      {item.severity}
                    </span>
                    <span style={styles.stateTag}>{item.workflow_state}</span>
                    <span style={styles.mono}>Tx {item.transaction_id.slice(0, 8)}</span>
                  </div>

                  {item.transaction && (
                    <div style={styles.txMeta}>
                      <strong>${(Number(item.transaction.amount_minor) / 100).toFixed(2)}</strong>
                      {' · '}
                      {item.transaction.merchant_category}
                      {' · '}
                      Country: {item.transaction.country_code}
                      {' · '}
                      Score: {item.transaction.risk_score}/100
                    </div>
                  )}

                  <ul style={styles.reasonList}>
                    {reasons.map((r, idx) => (
                      <li key={idx}>
                        <strong>{r.rule}:</strong> {r.detail}
                      </li>
                    ))}
                  </ul>

                  <div style={styles.actions}>
                    <button
                      disabled={busyId === item.id}
                      onClick={() => handleAction(item.id, 'INVESTIGATING')}
                      style={styles.btnSecondary}
                    >
                      Investigate
                    </button>
                    <button
                      disabled={busyId === item.id}
                      onClick={() => handleAction(item.id, 'RESOLVED_FRAUD')}
                      style={styles.btnDanger}
                    >
                      Confirm Fraud
                    </button>
                    {auth.user.role === 'ADMIN' && (
                      <button
                        disabled={busyId === item.id}
                        onClick={() => handleAction(item.id, 'RESOLVED_FALSE_POSITIVE', true)}
                        style={styles.btnSuccess}
                      >
                        False Positive + Unfreeze
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section style={styles.panel}>
          <div style={styles.panelHeader}>
            <h2 style={styles.panelTitle}>Live Transaction Ledger Stream</h2>
          </div>
          <div style={styles.scrollArea}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.th}>Time</th>
                  <th style={styles.th}>Amount</th>
                  <th style={styles.th}>MCC / Geo</th>
                  <th style={styles.th}>Risk</th>
                  <th style={styles.th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => (
                  <tr key={tx.id} style={styles.tr}>
                    <td style={styles.td}>
                      {new Date(tx.occurred_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                    <td style={styles.td}>${(Number(tx.amount_minor) / 100).toFixed(2)}</td>
                    <td style={styles.td}>
                      {tx.merchant_category} ({tx.country_code})
                    </td>
                    <td style={styles.td}>
                      <span
                        style={{
                          color: tx.risk_score >= 65 ? '#f43f5e' : '#94a3b8',
                          fontWeight: 600,
                        }}
                      >
                        {tx.risk_score}
                      </span>
                    </td>
                    <td style={styles.td}>
                      <span style={styles.statusPill(tx.status)}>{tx.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section style={{ ...styles.panel, marginTop: '20px' }}>
        <div style={styles.panelHeader}>
          <h2 style={styles.panelTitle}>Immutable Admin & System Audit Log</h2>
        </div>
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>Timestamp</th>
              <th style={styles.th}>Actor</th>
              <th style={styles.th}>Action</th>
              <th style={styles.th}>Entity</th>
              <th style={styles.th}>Metadata</th>
            </tr>
          </thead>
          <tbody>
            {auditLogs.map((log) => (
              <tr key={log.id} style={styles.tr}>
                <td style={styles.td}>{new Date(log.created_at).toLocaleString()}</td>
                <td style={styles.td}>
                  {log.actor_type}:{log.actor_id}
                </td>
                <td style={styles.td}>{log.action}</td>
                <td style={styles.td}>
                  {log.entity_type} ({String(log.entity_id).slice(0, 8)})
                </td>
                <td style={{ ...styles.td, fontFamily: 'monospace', fontSize: '12px' }}>
                  {JSON.stringify(log.metadata)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function KpiCard({ icon, label, value }) {
  return (
    <div style={styles.kpiCard}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ color: '#94a3b8', fontSize: '13px' }}>{label}</span>
        {icon}
      </div>
      <div style={{ fontSize: '26px', fontWeight: 700, marginTop: '8px' }}>{value}</div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: '100vh',
    background: '#020617',
    color: '#f8fafc',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    padding: '24px',
  },
  loginPage: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#020617',
    color: '#f8fafc',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  loginCard: {
    width: '360px',
    background: '#0f172a',
    border: '1px solid #1e293b',
    borderRadius: '8px',
    padding: '24px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  label: {
    fontSize: '12px',
    color: '#cbd5e1',
  },
  input: {
    background: '#1e293b',
    color: '#f8fafc',
    border: '1px solid #334155',
    borderRadius: '6px',
    padding: '8px 10px',
    fontSize: '13px',
  },
  btnPrimary: {
    marginTop: '6px',
    background: '#0284c7',
    color: '#fff',
    border: 'none',
    borderRadius: '6px',
    padding: '8px 12px',
    fontSize: '13px',
    fontWeight: 600,
    cursor: 'pointer',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '20px',
    flexWrap: 'wrap',
    gap: '12px',
  },
  roleTag: {
    fontSize: '12px',
    color: '#cbd5e1',
    background: '#1e293b',
    padding: '6px 10px',
    borderRadius: '6px',
  },
  wsPill: (ok) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '6px 12px',
    borderRadius: '999px',
    fontSize: '12px',
    fontWeight: 600,
    background: ok ? '#052e16' : '#450a0a',
    color: ok ? '#4ade80' : '#fca5a5',
    border: `1px solid ${ok ? '#166534' : '#991b1b'}`,
  }),
  kpiGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, 1fr)',
    gap: '16px',
    marginBottom: '20px',
  },
  kpiCard: {
    background: '#0f172a',
    border: '1px solid #1e293b',
    borderRadius: '8px',
    padding: '16px',
  },
  mainSplit: {
    display: 'grid',
    gridTemplateColumns: '1.1fr 1fr',
    gap: '16px',
  },
  panel: {
    background: '#0f172a',
    border: '1px solid #1e293b',
    borderRadius: '8px',
    padding: '16px',
  },
  panelHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '12px',
  },
  panelTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 600,
  },
  select: {
    background: '#1e293b',
    color: '#f8fafc',
    border: '1px solid #334155',
    borderRadius: '6px',
    padding: '4px 8px',
    fontSize: '12px',
  },
  scrollArea: {
    maxHeight: '420px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  alertCard: {
    background: '#1e293b',
    border: '1px solid #334155',
    borderRadius: '6px',
    padding: '12px',
  },
  alertTop: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginBottom: '6px',
  },
  badge: {
    padding: '2px 8px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 700,
  },
  stateTag: {
    fontSize: '11px',
    color: '#cbd5e1',
    background: '#0f172a',
    padding: '2px 6px',
    borderRadius: '4px',
  },
  mono: {
    fontFamily: 'monospace',
    fontSize: '12px',
    color: '#94a3b8',
    marginLeft: 'auto',
  },
  txMeta: {
    fontSize: '13px',
    color: '#e2e8f0',
    marginBottom: '6px',
  },
  reasonList: {
    margin: '0 0 10px 0',
    paddingLeft: '18px',
    fontSize: '12px',
    color: '#cbd5e1',
  },
  actions: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  btnSecondary: {
    background: '#334155',
    color: '#f8fafc',
    border: 'none',
    borderRadius: '4px',
    padding: '5px 10px',
    fontSize: '12px',
    cursor: 'pointer',
  },
  btnDanger: {
    background: '#be123c',
    color: '#fff',
    border: 'none',
    borderRadius: '4px',
    padding: '5px 10px',
    fontSize: '12px',
    cursor: 'pointer',
  },
  btnSuccess: {
    background: '#15803d',
    color: '#fff',
    border: 'none',
    borderRadius: '4px',
    padding: '5px 10px',
    fontSize: '12px',
    cursor: 'pointer',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '13px',
  },
  th: {
    textAlign: 'left',
    padding: '8px',
    borderBottom: '1px solid #334155',
    color: '#94a3b8',
    fontWeight: 600,
  },
  tr: {
    borderBottom: '1px solid #1e293b',
  },
  td: {
    padding: '8px',
  },
  statusPill: (status) => ({
    padding: '2px 6px',
    borderRadius: '4px',
    fontSize: '11px',
    fontWeight: 600,
    background: status === 'HELD' ? '#7c2d12' : '#064e3b',
    color: status === 'HELD' ? '#fdba74' : '#6ee7b7',
  }),
  muted: {
    color: '#64748b',
    fontSize: '13px',
  },
};