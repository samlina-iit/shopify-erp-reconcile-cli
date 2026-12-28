import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { renderMarkdownReport, SOP_BY_TYPE } from '../src/report.js';
import { buildDiffRows } from '../src/grading.js';

describe('renderMarkdownReport', () => {
  it('renders overview tables, severity groups, and per-type SOP', () => {
    const rows = buildDiffRows({
      orderItems: [
        { type: 'MISSING_IN_ERP', orderKey: '#1001', messageZh: '补录订单。', messageEn: 'Backfill.', shopify: { total: 59.9, currency: 'USD' } },
      ],
      inventoryItems: [
        { type: 'INVENTORY_DRIFT', direction: 'phantom_stock', delta: 5, orderKey: 'SKU-1', messageZh: '盘点同步。', messageEn: 'Count.', shopify: { available: 10 }, erp: { available: 5 } },
      ],
    });
    const md = renderMarkdownReport({
      rows,
      counters: {
        orders: { shopifyOrders: 3, erpOrders: 2, cancelledSkipped: 0, unverifiable: 0 },
        inventory: { inventoryItemsChecked: 4, inventoryUnverifiable: 1, inventoryErpRowsWithoutShopifyData: 0 },
      },
      warnings: ['某行金额不是合法数字'],
      inputs: ['Shopify订单=a.csv', 'ERP订单=b.csv'],
      options: { amountTolerance: 0.01, qtyTolerance: 0 },
      now: new Date('2026-12-28T08:00:00Z'),
    });
    assert.match(md, /2026-12-28 08:00:00/);
    assert.match(md, /Shopify订单=a\.csv/);
    assert.match(md, /漏单（Shopify 有、ERP 无） \| 1/);
    assert.match(md, /\| P1 · critical（立即处理） \| 1 \|/);
    assert.match(md, /\| P3 · medium（本周盘点同步） \| 1 \|/);
    assert.match(md, /订单对账：Shopify 订单 3 条/);
    assert.match(md, /库存对账：Shopify 库存行 4 条/);
    assert.match(md, /### P1 · critical（立即处理）（1 条）/);
    assert.match(md, /#1001：Shopify=59\.9 USD/);
    assert.match(md, /建议：补录订单。/);
    assert.match(md, /在 ERP 中按订单号、金额、下单时间手工补录该订单/);
    assert.match(md, /数据质量警告/);
    assert.match(md, /某行金额不是合法数字/);
    assert.match(md, /已脱敏：不含买家姓名、电话、详细地址、邮箱/);
  });

  it('renders a clean report when no discrepancies exist', () => {
    const md = renderMarkdownReport({
      rows: [],
      counters: {},
      warnings: [],
      inputs: ['a.csv'],
      options: { amountTolerance: 0.01, qtyTolerance: 0 },
      now: new Date('2026-12-28T08:00:00Z'),
    });
    assert.match(md, /（无差异） \| 0/);
    assert.match(md, /未发现超出容差的差异/);
  });

  it('SOP covers all four discrepancy types', () => {
    assert.deepEqual(Object.keys(SOP_BY_TYPE), [
      'MISSING_IN_ERP',
      'MISSING_IN_SHOPIFY',
      'AMOUNT_MISMATCH',
      'INVENTORY_DRIFT',
    ]);
  });
});
