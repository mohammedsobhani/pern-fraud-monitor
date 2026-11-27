# PERN Banking & FinTech Anomaly & Fraud Monitor

A real-time transaction processing and fraud monitoring system built with **PostgreSQL**, **Express**, **React (Vite)**, and **Node.js**, featuring ACID row-level locking, idempotency deduplication, automated risk scoring, role-based access control (RBAC), immutable audit logging, and live WebSocket streaming.

## Key Features

- **ACID Transaction Pipeline:** Executes money movement, balance checks, risk evaluation, alert generation, and account auto-freezing inside database transactions (`BEGIN` / `COMMIT` / `ROLLBACK`).
- **Concurrency & Double-Spend Protection:** Uses `SELECT ... FOR UPDATE` row-level locks on account records so simultaneous requests cannot race on balances.
- **Idempotency Deduplication:** Supports `Idempotency-Key` request headers to safely handle network retries without duplicate debits.
- **Real-Time Risk Scoring & Auto-Freeze:** Evaluates transaction velocity, amount anomalies, merchant categories, and country mismatches (`0–100` score; `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`), holding high-risk payments (`HELD`) and auto-freezing accounts on `CRITICAL` risk.
- **Role-Based Access Control (RBAC):** Authenticates users via JWT and enforces role permissions (`ANALYST` vs. `ADMIN`), restricting account unfreezing to `ADMIN` users.
- **Immutable Audit Logs:** Records sensitive actions and state transitions in an append-only audit trail protected against updates and deletions.
- **Live Operations Dashboard:** Streams `transaction.created`, `alert.created`, and `alert.updated` events over WebSockets (`/ws`) to a React + Recharts UI.

## Project Structure

```text
pern-fraud-monitor/
├── pern-fraud-client/   # React + Vite frontend with Recharts & live WebSocket client
└── pern-fraud-server/   # Node.js + Express REST API, WebSocket server, simulator & tests
