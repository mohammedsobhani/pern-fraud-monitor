import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

const HIGH_RISK_MCC = new Set(['CRYPTO', 'WIRE_TRANSFER', 'GAMBLING', 'LUXURY_GOODS']);

async function getAiRiskAdjustment(features) {
  let boost = 0;
  if (HIGH_RISK_MCC.has(features.merchantCategory) && features.amountRatio > 2.5) {
    boost += 18;
  }
  if (features.isForeign && features.txLast5m >= 2) {
    boost += 15;
  }
  return boost;
}

export async function evaluateRisk(client, account, txInput) {
  const reasons = [];
  let score = 5;

  const statsRes = await client.query(
    `SELECT
       COUNT(*) FILTER (WHERE occurred_at >= NOW() - INTERVAL '5 minutes')::int AS tx_last_5m,
       COALESCE(AVG(amount_minor) FILTER (WHERE occurred_at >= NOW() - INTERVAL '30 days'), 15000)::numeric AS avg_30d
     FROM transactions
     WHERE account_id = $1 AND status = 'APPROVED'`,
    [account.id]
  );

  const { tx_last_5m: txLast5m, avg_30d: avg30d } = statsRes.rows[0];
  const amountRatio = Number(txInput.amountMinor) / Math.max(Number(avg30d), 1);

  if (txLast5m >= 3) {
    score += 35;
    reasons.push({ rule: 'HIGH_VELOCITY_5M', detail: `${txLast5m + 1} transactions in 5m` });
  } else if (txLast5m === 2) {
    score += 15;
    reasons.push({ rule: 'ELEVATED_VELOCITY_5M', detail: '3 transactions in 5m' });
  }

  const isForeign = txInput.countryCode !== account.home_country;
  if (isForeign) {
    score += 25;
    reasons.push({
      rule: 'COUNTRY_MISMATCH',
      detail: `Expected ${account.home_country}, got ${txInput.countryCode}`,
    });
  }

  if (amountRatio >= 4.0) {
    score += 35;
    reasons.push({
      rule: 'AMOUNT_SPIKE',
      detail: `${amountRatio.toFixed(1)}x 30-day average`,
    });
  } else if (amountRatio >= 2.5) {
    score += 18;
    reasons.push({
      rule: 'ELEVATED_AMOUNT',
      detail: `${amountRatio.toFixed(1)}x 30-day average`,
    });
  }

  const aiBoost = await getAiRiskAdjustment({
    merchantCategory: txInput.merchantCategory,
    amountRatio,
    isForeign,
    txLast5m,
  });

  if (aiBoost > 0) {
    score += aiBoost;
    reasons.push({ rule: 'AI_ANOMALY_MODEL', detail: `Feature interaction boost (+${aiBoost})` });
  }

  const finalScore = Math.min(100, Math.max(0, Math.round(score)));

  let severity = 'LOW';
  if (finalScore >= 85) severity = 'CRITICAL';
  else if (finalScore >= 65) severity = 'HIGH';
  else if (finalScore >= 40) severity = 'MEDIUM';

  return { score: finalScore, severity, reasons };
}