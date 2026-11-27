import { useEffect, useRef, useState, useCallback } from 'react';

const API_BASE = 'http://localhost:4000';
const WS_BASE = 'ws://localhost:4000/ws';

export function useFraudStream(token) {
  const [connected, setConnected] = useState(false);
  const [transactions, setTransactions] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const wsRef = useRef(null);

  const refreshAuditLogs = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API_BASE}/api/audit-logs`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setAuditLogs(await res.json());
      }
    } catch {
      // Ignore transient network errors
    }
  }, [token]);

  useEffect(() => {
    if (!token) {
      setConnected(false);
      return;
    }

    let active = true;
    let reconnectTimer;

    async function hydrate() {
      try {
        const res = await fetch(`${API_BASE}/api/bootstrap`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && active) {
          const data = await res.json();
          setTransactions(data.transactions || []);
          setAlerts(data.alerts || []);
          setAuditLogs(data.auditLogs || []);
        }
      } catch {
        // Backend may still be starting
      }
    }

    function connect() {
      const ws = new WebSocket(`${WS_BASE}?token=${encodeURIComponent(token)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (active) setConnected(true);
      };

      ws.onclose = () => {
        if (!active) return;
        setConnected(false);
        reconnectTimer = setTimeout(connect, 2000);
      };

      ws.onmessage = (evt) => {
        const { event, payload } = JSON.parse(evt.data);

        if (event === 'transaction.created') {
          setTransactions((prev) => [payload, ...prev.slice(0, 49)]);
        } else if (event === 'alert.created') {
          const enriched = { ...payload.alert, transaction: payload.transaction };
          setAlerts((prev) => [enriched, ...prev.slice(0, 49)]);
          if (payload.alert.severity === 'CRITICAL') {
            refreshAuditLogs();
          }
        } else if (event === 'alert.updated') {
          setAlerts((prev) =>
            prev.map((a) => (a.id === payload.id ? { ...a, ...payload } : a))
          );
          refreshAuditLogs();
        }
      };
    }

    hydrate();
    connect();

    return () => {
      active = false;
      clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [token, refreshAuditLogs]);

  const updateAlertState = async (alertId, workflowState, unfreezeAccount = false) => {
    const res = await fetch(`${API_BASE}/api/alerts/${alertId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ workflowState, unfreezeAccount }),
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to update alert');
    }
    return res.json();
  };

  return { connected, transactions, alerts, auditLogs, updateAlertState };
}