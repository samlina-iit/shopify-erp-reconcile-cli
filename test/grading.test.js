import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  gradeSeverity,
  buildDiffRows,
  renderDiffCsv,
  SEVERITY_ORDER,
  SEVERITY_LABELS,
  TYPE_LABELS_ZH,
} from '../src/grading.js';

describe('gradeSeverity (P1–P4)', () => {
  it('P1: missing-in-ERP order', () => {
    assert.equal(gradeSeverity({ type: 'MISSING_IN_ERP' }), 'critical');
  });

  it('P1: currency mismatch, cancelled-in-Shopify-but-ERP-active, and large amount deltas', () => {
    assert.equal(gradeSeverity({ type: 'AMOUNT_MISMATCH', reason: 'currency_mismatch', delta: 0 }), 'critical');
    assert.equal(gradeSeverity({ type: 'AMOUNT_MISMATCH', reason: 'shopify_cancelled_erp_active' }), 'critical');
    assert.equal(gradeSeverity({ type: 'AMOUNT_MISMATCH', reason: 'amount_delta', delta: -150 }), 'critical');
  });

  it('P2: plain amount mismatch, small oversell risk, missing-in-Shopify', () => {
    assert.equal(gradeSeverity({ type: 'AMOUNT_MISMATCH', reason: 'amount_delta', delta: 5 }), 'high');
    assert.equal(gradeSeverity({ type: 'INVENTORY_DRIFT', direction: 'oversell_risk', delta: -3 }), 'high');
    assert.equal(gradeSeverity({ type: 'MISSING_IN_SHOPIFY' }), 'high');
  });

  it('P1 oversell threshold at |delta| >= 10', () => {
    assert.equal(gradeSeverity({ type: 'INVENTORY_DRIFT', direction: 'oversell_risk', delta: -10 }), 'critical');
    assert.equal(gradeSeverity({ type: 'INVENTORY_DRIFT', direction: 'oversell_risk', delta: -9.99 }), 'high');
  });

  it('P3: phantom stock', () => {
    assert.equal(gradeSeverity({ type: 'INVENTORY_DRIFT', direction: 'phantom_stock', delta: 25 }), 'medium');
  });

  it('P4: unknown types', () => {
    assert.equal(gradeSeverity({ type: 'SOMETHING_ELSE' }), 'low');
  });
});

describe('buildDiffRows', () => {
  it('flattens order and inventory items, sorted by severity P1→P4', () => {
    const rows = buildDiffRows({
      orderItems: [
        { type: 'MISSING_IN_SHOPIFY', orderKey: 'SO-1', messageZh: 'z1', messageEn: 'e1', erp: { total: 88, currency: 'USD' } },
        { type: 'MISSING_IN_ERP', orderKey: '#1001', messageZh: 'z2', messageEn: 'e2', shopify: { total: 59.9, currency: 'USD' } },
      ],
      inventoryItems: [
        { type: 'INVENTORY_DRIFT', direction: 'phantom_stock', delta: 5, orderKey: 'SKU-1', messageZh: 'z3', messageEn: 'e3', shopify: { available: 10 }, erp: { available: 5 } },
      ],
    });
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => r.severity), ['critical', 'high', 'medium']);
    assert.equal(rows[0].object, '#1001');
    assert.equal(rows[0].shopifyValue, '59.9 USD');
    assert.equal(rows[0].erpValue, '(无记录)');
    assert.equal(rows[1].mode, '订单对账');
    assert.equal(rows[2].mode, '库存对账');
    assert.equal(rows[2].erpValue, '5');
    assert.equal(rows[2].reason, 'phantom_stock');
  });
});

describe('renderDiffCsv', () => {
  it('renders the bilingual header and escapes commas', () => {
    const csv = renderDiffCsv([
      {
        mode: '订单对账',
        type: 'AMOUNT_MISMATCH',
        severity: 'high',
        object: '#1001',
        shopifyValue: '100 USD',
        erpValue: '95, USD',
        delta: 5,
        reason: 'amount_delta',
        actionZh: '核对订单,确认退款',
        actionEn: 'Check, then fix',
      },
    ]);
    const lines = csv.trim().split('\n');
    assert.equal(
      lines[0],
      '模式,差异类型,差异类型(中文),严重度,对象(单号/SKU),Shopify值,ERP值,差异值,原因,建议动作(中文),建议动作(英文)'
    );
    assert.match(lines[1], /AMOUNT_MISMATCH/);
    assert.match(lines[1], /"95, USD"/);
    assert.match(lines[1], /"核对订单,确认退款"/);
    assert.match(lines[1], /金额不一致/);
  });

  it('labels & order constants stay consistent', () => {
    assert.deepEqual(SEVERITY_ORDER, ['critical', 'high', 'medium', 'low']);
    assert.equal(SEVERITY_LABELS.critical, 'P1 · critical（立即处理）');
    assert.equal(TYPE_LABELS_ZH.MISSING_IN_ERP, '漏单（Shopify 有、ERP 无）');
  });
});
