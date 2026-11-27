import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Cell,
} from 'recharts';

const SEVERITY_COLORS = {
  LOW: '#38bdf8',
  MEDIUM: '#facc15',
  HIGH: '#fb923c',
  CRITICAL: '#f43f5e',
};

export function RiskCharts({ transactions, alerts }) {
  const streamSeries = useMemo(() => {
    return [...transactions]
      .slice(0, 20)
      .reverse()
      .map((tx) => ({
        time: new Date(tx.occurred_at).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        amountUsd: Number((Number(tx.amount_minor) / 100).toFixed(2)),
        riskScore: tx.risk_score,
      }));
  }, [transactions]);

  const severityCounts = useMemo(() => {
    const counts = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
    for (const a of alerts) {
      if (counts[a.severity] !== undefined) counts[a.severity] += 1;
    }
    return Object.entries(counts).map(([severity, count]) => ({ severity, count }));
  }, [alerts]);

  return (
    <div style={styles.grid}>
      <div style={styles.card}>
        <h3 style={styles.heading}>Live Amount ($) vs. Risk Score (Last 20 Tx)</h3>
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <ComposedChart data={streamSeries}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="time" stroke="#94a3b8" fontSize={11} />
              <YAxis yAxisId="left" stroke="#38bdf8" fontSize={11} />
              <YAxis
                yAxisId="right"
                orientation="right"
                domain={[0, 100]}
                stroke="#f43f5e"
                fontSize={11}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  color: '#f8fafc',
                }}
              />
              <Area
                yAxisId="left"
                type="monotone"
                dataKey="amountUsd"
                name="Amount ($)"
                fill="#0284c7"
                fillOpacity={0.25}
                stroke="#38bdf8"
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="riskScore"
                name="Risk Score"
                stroke="#f43f5e"
                strokeWidth={2}
                dot={{ r: 3 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div style={styles.card}>
        <h3 style={styles.heading}>Alerts by Severity</h3>
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <BarChart data={severityCounts}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="severity" stroke="#94a3b8" fontSize={12} />
              <YAxis allowDecimals={false} stroke="#94a3b8" fontSize={12} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  color: '#f8fafc',
                }}
              />
              <Bar dataKey="count" name="Alerts" radius={[4, 4, 0, 0]}>
                {severityCounts.map((entry) => (
                  <Cell key={entry.severity} fill={SEVERITY_COLORS[entry.severity]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}

const styles = {
  grid: {
    display: 'grid',
    gridTemplateColumns: '2fr 1fr',
    gap: '16px',
    marginBottom: '20px',
  },
  card: {
    background: '#0f172a',
    border: '1px solid #1e293b',
    borderRadius: '8px',
    padding: '16px',
  },
  heading: {
    margin: '0 0 12px 0',
    fontSize: '14px',
    fontWeight: 600,
    color: '#e2e8f0',
  },
};