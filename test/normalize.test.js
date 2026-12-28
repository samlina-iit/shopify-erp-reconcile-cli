import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  toAmount,
  toFiniteNumber,
  normalizeOrderKey,
  looksCancelled,
  mapErpHeaders,
  normalizeErpOrderRows,
  normalizeErpInventoryRows,
  normalizeShopifyOrderRows,
  normalizeShopifyInventoryRows,
  adoptInventoryItemIds,
  ReconcileValidationError,
} from '../src/normalize.js';

describe('number & key helpers', () => {
  it('toAmount tolerates currency symbols, whitespace, and thousands separators', () => {
    assert.equal(toAmount('$1,299.50'), 1299.5);
    assert.equal(toAmount(' 88.00 '), 88);
    assert.equal(toAmount('abc'), null);
    assert.equal(toAmount(''), null);
    assert.equal(toAmount(null), null);
    assert.equal(toAmount('-12.5'), -12.5);
  });

  it('toFiniteNumber rejects non-numeric strings without cleaning', () => {
    assert.equal(toFiniteNumber('120'), 120);
    assert.equal(toFiniteNumber('1,200'), null);
    assert.equal(toFiniteNumber(''), null);
    assert.equal(toFiniteNumber(undefined), null);
  });

  it('normalizeOrderKey strips #, whitespace, and case', () => {
    assert.equal(normalizeOrderKey('# 1001 '), '1001');
    assert.equal(normalizeOrderKey('SO-2001'), 'so-2001');
  });

  it('looksCancelled recognizes bilingual cancel markers', () => {
    assert.equal(looksCancelled('cancelled'), true);
    assert.equal(looksCancelled('退款'), true);
    assert.equal(looksCancelled('paid'), false);
  });
});

describe('mapErpHeaders', () => {
  it('resolves bilingual aliases automatically (Chinese ERP export)', () => {
    const { mapping, required } = mapErpHeaders(['订单号', '订单金额', '币种', '订单状态', '下单时间'], null, { kind: 'orders' });
    assert.equal(mapping.orderId, 0);
    assert.equal(mapping.total, 1);
    assert.equal(mapping.currency, 2);
    assert.equal(mapping.status, 3);
    assert.equal(mapping.date, 4);
    assert.deepEqual(required, ['orderId', 'total']);
  });

  it('explicit fieldMap wins over aliases', () => {
    const { mapping } = mapErpHeaders(['Ref', 'Grand Total'], { orderId: 'Ref', total: 'Grand Total' }, { kind: 'orders' });
    assert.equal(mapping.orderId, 0);
    assert.equal(mapping.total, 1);
  });

  it('throws a coded error when required columns are missing', () => {
    assert.throws(
      () => mapErpHeaders(['sku', '备注'], null, { kind: 'orders' }),
      (err) => err instanceof ReconcileValidationError && err.code === 'ERP_MAPPING_FAILED' && err.extra.missingFields.includes('orderId')
    );
  });

  it('inventory kind accepts SKU-only exports and requires one item key', () => {
    // Pure-SKU ERP export: sku carries the key, inventoryItemId stays null.
    const { mapping, required } = mapErpHeaders(['SKU', '可用库存'], null, { kind: 'inventory' });
    assert.equal(mapping.sku, 0);
    assert.equal(mapping.inventoryItemId, null);
    assert.equal(mapping.available, 1);
    assert.deepEqual(required, ['available']);

    // available stays required: a lone SKU column must keep failing.
    assert.throws(
      () => mapErpHeaders(['SKU'], null, { kind: 'inventory' }),
      (err) => err.code === 'ERP_MAPPING_FAILED' && err.extra.missingFields.includes('available')
    );

    // No item key at all (neither id nor SKU): clear bilingual guidance.
    assert.throws(
      () => mapErpHeaders(['可用库存'], null, { kind: 'inventory' }),
      (err) =>
        err.code === 'ERP_MAPPING_FAILED' &&
        err.extra.missingFields.includes('inventoryItemId') &&
        /SKU/.test(err.extra.message.zh)
    );
  });

  it('resolves the English ERP header "On hand" for available qty', () => {
    const { mapping } = mapErpHeaders(['SKU', 'On hand'], null, { kind: 'inventory' });
    assert.equal(mapping.sku, 0);
    assert.equal(mapping.inventoryItemId, null);
    assert.equal(mapping.available, 1);
    const compact = mapErpHeaders(['SKU', 'ONHAND'], null, { kind: 'inventory' });
    assert.equal(compact.mapping.available, 1);
  });

  it('explicit fieldMap wins over alias scanning for inventory keys', () => {
    const headers = ['SKU', '库存项目ID', '可用库存'];
    const { mapping, report } = mapErpHeaders(headers, { inventoryItemId: '库存项目ID' }, { kind: 'inventory' });
    assert.equal(mapping.inventoryItemId, 1);
    assert.equal(report.inventoryItemId.via, 'fieldMap');
    assert.equal(mapping.sku, 0);
  });
});

describe('normalizeErpOrderRows', () => {
  const headers = ['订单号', '订单金额', '币种', '订单状态', '下单时间'];

  it('normalizes rows with cleaned amounts and cancel flags', () => {
    const rows = normalizeErpOrderRows(headers, [
      ['#1001', '59.90', 'USD', 'paid', '2026-12-24'],
      ['SO-2001', '$1,299.50', 'usd', '已取消', '2026-12-25'],
      ['', '10.00', 'USD', 'paid', '2026-12-26'],
    ], null);
    assert.equal(rows.length, 2); // blank order id skipped
    assert.deepEqual(rows[0].keys, ['1001']);
    assert.equal(rows[0].total, 59.9);
    assert.equal(rows[0].cancelled, false);
    assert.equal(rows[0].day, '2026-12-24');
    assert.equal(rows[1].total, 1299.5);
    assert.equal(rows[1].cancelled, true);
    assert.equal(rows[1].currency, 'USD');
  });

  it('unparseable amounts become null (unverifiable later)', () => {
    const rows = normalizeErpOrderRows(headers, [['#1009', 'N/A', 'USD', 'paid', '2026-12-24']], null);
    assert.equal(rows[0].total, null);
  });
});

describe('normalizeErpInventoryRows', () => {
  it('keeps strict quantity parsing and skips empty rows', () => {
    const rows = normalizeErpInventoryRows(['SKU', '库存项目ID', '可用库存'], [
      ['HOOD-BLK-M', '41575223456781', '120'],
      ['MUG-WHITE', '', '42'],
      ['', '', '5'],
    ], null);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].available, 120);
    assert.equal(rows[0].inventoryItemId, '41575223456781');
    assert.equal(rows[1].sku, 'MUG-WHITE');
  });

  it('SKU-only ERP inventory export normalizes with an empty item id', () => {
    const rows = normalizeErpInventoryRows(['SKU', '可用库存'], [['HOOD-BLK-M', '120']], null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sku, 'HOOD-BLK-M');
    assert.equal(rows[0].inventoryItemId, ''); // no fake id — SKU is the key
    assert.equal(rows[0].available, 120);
  });
});

describe('normalizeShopify*Rows', () => {
  it('maps a standard Shopify order export (Name, Total, Currency, Cancelled at)', () => {
    const { orders } = normalizeShopifyOrderRows(
      ['Name', 'Total', 'Currency', 'Financial Status', 'Created at', 'Cancelled at'],
      [
        ['#1001', '59.90', 'USD', 'paid', '2026-12-24', ''],
        ['#1003', '260.50', 'USD', 'refunded', '2026-12-25', '2026-12-26'],
        ['#1004', 'bad', 'USD', 'paid', '2026-12-27', ''],
      ]
    );
    assert.equal(orders.length, 3);
    assert.equal(orders[0].name, '#1001');
    assert.deepEqual(orders[0].keys, ['1001']);
    assert.equal(orders[0].totalPrice, 59.9);
    assert.equal(orders[0].cancelledAt, null);
    assert.equal(orders[1].cancelledAt, '2026-12-26');
    assert.equal(orders[2].totalPrice, null);
  });

  it('derives cancelledAt from a cancelled financial status', () => {
    const { orders } = normalizeShopifyOrderRows(['Name', 'Total', 'Financial Status'], [
      ['#1003', '260.50', 'refunded'],
    ]);
    assert.equal(orders[0].cancelledAt, 'status:cancelled');
  });

  it('maps a SKU-only Shopify inventory export', () => {
    const { entries } = normalizeShopifyInventoryRows(['SKU', 'On hand'], [
      ['HOOD-BLK-M', '118'],
      ['HOOD-BLK-L', '86'],
    ]);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].inventoryItemId, '');
    assert.equal(entries[0].available, 118);
  });
});

describe('adoptInventoryItemIds', () => {
  it('pairs SKU-only rows with the other side unique SKU→ID mapping', () => {
    const shopify = [
      { inventoryItemId: '', sku: 'HOOD-BLK-M', available: 118 },
      { inventoryItemId: '', sku: 'MUG-WHITE', available: 42 },
    ];
    const erp = [
      { inventoryItemId: '41575223456781', sku: 'HOOD-BLK-M', available: 120 },
      { inventoryItemId: '41575223456827', sku: 'MUG-WHITE', available: 42 },
    ];
    const warnings = adoptInventoryItemIds(shopify, erp);
    assert.equal(warnings.length, 0);
    assert.equal(shopify[0].inventoryItemId, '41575223456781');
    assert.equal(shopify[1].inventoryItemId, '41575223456827');
  });

  it('warns when a SKU-only row cannot be paired', () => {
    const shopify = [{ inventoryItemId: '', sku: 'ORPHAN-1', available: 3 }];
    const erp = [];
    const warnings = adoptInventoryItemIds(shopify, erp);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /ORPHAN-1/);
  });

  it('does not warn when both sides carry the same SKU without ids (SKU pairing still works)', () => {
    const shopify = [{ inventoryItemId: '', sku: 'HOOD-BLK-M', available: 118 }];
    const erp = [{ inventoryItemId: '', sku: 'HOOD-BLK-M', available: 120 }];
    const warnings = adoptInventoryItemIds(shopify, erp);
    assert.equal(warnings.length, 0);
  });

  it('warns on both sides when there is no common key at all', () => {
    const shopify = [{ inventoryItemId: '', sku: 'A-1', available: 5 }];
    const erp = [{ inventoryItemId: '9001', sku: '', available: 5 }];
    const warnings = adoptInventoryItemIds(shopify, erp);
    assert.equal(warnings.length, 1); // Shopify row has no same-SKU ERP counterpart
    assert.match(warnings[0], /A-1/);
  });
});
