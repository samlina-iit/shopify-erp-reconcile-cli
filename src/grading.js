/**
 * P1–P4 severity grading, diff-row shaping, and diff-detail CSV rendering.
 *
 * Grading rules (aligned with the delivered S0 reconcile toolkit):
 *  - P1 critical: missing-in-ERP orders; amount mismatches caused by currency
 *    mismatch or Shopify-cancelled-but-ERP-active; oversell-risk inventory
 *    drift with |delta| >= 10; amount mismatch with |delta| >= 100.
 *  - P2 high: plain amount mismatches; oversell-risk drift with |delta| < 10;
 *    missing-in-Shopify (extra ERP documents).
 *  - P3 medium: phantom stock (ERP lower than Shopify).
 *  - P4 low: reserved tier — within-tolerance diffs are filtered out upstream
 *    and never produce rows.
 */

import { csvEscape } from './csv.js';

export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

export const SEVERITY_LABELS = {
  critical: 'P1 · critical（立即处理）',
  high: 'P2 · high（当日处理）',
  medium: 'P3 · medium（本周盘点同步）',
  low: 'P4 · low（保留级）',
};

export const TYPE_LABELS_ZH = {
  MISSING_IN_ERP: '漏单（Shopify 有、ERP 无）',
  MISSING_IN_SHOPIFY: '多单（ERP 有、Shopify 无）',
  AMOUNT_MISMATCH: '金额不一致',
  INVENTORY_DRIFT: '库存漂移',
};

/** Grade one reconciliation item into P1–P4 (critical/high/medium/low). */
export function gradeSeverity(item) {
  switch (item.type) {
    case 'MISSING_IN_ERP':
      return 'critical';
    case 'MISSING_IN_SHOPIFY':
      return 'high';
    case 'AMOUNT_MISMATCH':
      if (item.reason === 'currency_mismatch' || item.reason === 'shopify_cancelled_erp_active') {
        return 'critical';
      }
      return Math.abs(item.delta ?? 0) >= 100 ? 'critical' : 'high';
    case 'INVENTORY_DRIFT':
      if (item.direction === 'oversell_risk') {
        return Math.abs(item.delta) >= 10 ? 'critical' : 'high';
      }
      return 'medium';
    default:
      return 'low';
  }
}

function formatOrderAmount(side) {
  if (!side) return '';
  const amount = side.total ?? '';
  return `${amount} ${side.currency || ''}`.trim();
}

function formatInventoryQty(side) {
  if (!side) return '';
  if (side.available !== undefined) return String(side.available);
  return '';
}

/** Flatten order + inventory reconciliation items into graded diff rows. */
export function buildDiffRows({ orderItems = [], inventoryItems = [] } = {}) {
  const rows = [];
  for (const item of orderItems) {
    rows.push({
      mode: '订单对账',
      type: item.type,
      severity: gradeSeverity(item),
      object: item.orderKey,
      shopifyValue: item.shopify
        ? formatOrderAmount({ total: item.shopify.total, currency: item.shopify.currency })
        : '(无记录)',
      erpValue: item.erp
        ? formatOrderAmount({ total: item.erp.total, currency: item.erp.currency })
        : '(无记录)',
      delta: item.delta ?? '',
      reason: item.reason || '',
      actionZh: item.messageZh || '',
      actionEn: item.messageEn || '',
    });
  }
  for (const item of inventoryItems) {
    rows.push({
      mode: '库存对账',
      type: item.type,
      severity: gradeSeverity(item),
      object: item.orderKey,
      shopifyValue: item.shopify ? formatInventoryQty({ available: item.shopify.available }) : '(无记录)',
      erpValue: item.erp ? formatInventoryQty({ available: item.erp.available }) : '(无记录)',
      delta: item.delta ?? '',
      reason: item.direction || '',
      actionZh: item.messageZh || '',
      actionEn: item.messageEn || '',
    });
  }
  return rows.sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
  );
}

/** Render graded diff rows as a CSV (UTF-8, header first). */
export function renderDiffCsv(rows) {
  const header = [
    '模式',
    '差异类型',
    '差异类型(中文)',
    '严重度',
    '对象(单号/SKU)',
    'Shopify值',
    'ERP值',
    '差异值',
    '原因',
    '建议动作(中文)',
    '建议动作(英文)',
  ];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.mode,
        row.type,
        TYPE_LABELS_ZH[row.type] || row.type,
        row.severity,
        row.object,
        row.shopifyValue,
        row.erpValue,
        row.delta,
        row.reason || '',
        row.actionZh,
        row.actionEn,
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return `${lines.join('\n')}\n`;
}
