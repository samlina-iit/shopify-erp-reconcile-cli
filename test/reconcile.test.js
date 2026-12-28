import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  reconcileOrders,
  reconcileInventory,
  DEFAULT_AMOUNT_TOLERANCE,
  DEFAULT_QTY_TOLERANCE,
} from '../src/reconcile.js';

function shopifyOrder(overrides = {}) {
  return {
    id: '',
    name: '#1001',
    keys: ['1001'],
    totalPrice: 59.9,
    currency: 'USD',
    financialStatus: 'paid',
    cancelledAt: null,
    createdAt: '2026-12-24',
    ...overrides,
  };
}

function erpOrder(overrides = {}) {
  return {
    displayId: '#1001',
    keys: ['1001'],
    total: 59.9,
    currency: 'USD',
    status: 'paid',
    cancelled: false,
    day: '2026-12-24',
    ...overrides,
  };
}

describe('reconcileOrders', () => {
  it('flags MISSING_IN_ERP (漏单) for Shopify orders absent from the ERP', () => {
    const { items, counters } = reconcileOrders({
      shopifyOrders: [shopifyOrder()],
      erpOrders: [],
      windowStart: null,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'MISSING_IN_ERP');
    assert.equal(items[0].severity, 'critical');
    assert.equal(items[0].orderKey, '#1001');
    assert.equal(items[0].erp, null);
    assert.match(items[0].messageZh, /补录/);
    assert.equal(counters.shopifyOrders, 1);
    assert.equal(counters.erpOrders, 0);
  });

  it('flags MISSING_IN_SHOPIFY (多单) for ERP rows with no Shopify order', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [],
      erpOrders: [erpOrder({ displayId: 'SO-2001', keys: ['so-2001'] })],
      windowStart: null,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'MISSING_IN_SHOPIFY');
    assert.equal(items[0].severity, 'warning');
    assert.match(items[0].messageZh, /手工单/);
  });

  it('excludes out-of-window unmatched ERP rows when windowStart is set', () => {
    const { items, counters } = reconcileOrders({
      shopifyOrders: [],
      erpOrders: [erpOrder({ displayId: 'SO-1999', keys: ['so-1999'], day: '2026-01-01' })],
      windowStart: '2026-12-01',
    });
    assert.equal(items.length, 0);
    assert.equal(counters.erpOutsideWindow, 1);
  });

  it('flags AMOUNT_MISMATCH (金额不一致) beyond tolerance, with delta and reason', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ totalPrice: 100 })],
      erpOrders: [erpOrder({ total: 95 })],
      windowStart: null,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'AMOUNT_MISMATCH');
    assert.equal(items[0].reason, 'amount_delta');
    assert.equal(items[0].delta, 5);
  });

  it('treats within-tolerance amounts as clean', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ totalPrice: 100.005 })],
      erpOrders: [erpOrder({ total: 100 })],
      windowStart: null,
      amountTolerance: DEFAULT_AMOUNT_TOLERANCE,
    });
    assert.equal(items.length, 0);
  });

  it('flags currency mismatch even when the amount delta is within tolerance', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ totalPrice: 100, currency: 'USD' })],
      erpOrders: [erpOrder({ total: 100, currency: 'EUR' })],
      windowStart: null,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].reason, 'currency_mismatch');
  });

  it('flags shopify_cancelled_erp_active when Shopify cancelled but ERP row is active', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ cancelledAt: '2026-12-26' })],
      erpOrders: [erpOrder({ cancelled: false })],
      windowStart: null,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'AMOUNT_MISMATCH');
    assert.equal(items[0].reason, 'shopify_cancelled_erp_active');
  });

  it('skips cancelled Shopify orders that are also absent in ERP', () => {
    const { items, counters } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ cancelledAt: '2026-12-26' })],
      erpOrders: [],
      windowStart: null,
    });
    assert.equal(items.length, 0);
    assert.equal(counters.cancelledSkipped, 1);
  });

  it('counts matched rows with null totals as unverifiable', () => {
    const { items, counters } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ totalPrice: null })],
      erpOrders: [erpOrder({ total: 59.9 })],
      windowStart: null,
    });
    assert.equal(items.length, 0);
    assert.equal(counters.unverifiable, 1);
  });

  it('matches via orderNumber alias keys', () => {
    const { items } = reconcileOrders({
      shopifyOrders: [shopifyOrder({ name: '#1001', keys: ['1001', '1001a'] })],
      erpOrders: [erpOrder({ displayId: 'ERP-REF', keys: ['1001a'] })],
      windowStart: null,
    });
    assert.equal(items.length, 0);
  });
});

describe('reconcileInventory', () => {
  function shopifyInv(overrides = {}) {
    return { inventoryItemId: '41575223456781', sku: 'HOOD-BLK-M', available: 118, locationId: '', ...overrides };
  }
  function erpInv(overrides = {}) {
    return { inventoryItemId: '41575223456781', sku: 'HOOD-BLK-M', available: 120, ...overrides };
  }

  it('flags INVENTORY_DRIFT oversell_risk when ERP qty is higher (delta < 0)', () => {
    const { items, counters } = reconcileInventory({
      shopifyInventory: [shopifyInv()],
      erpInventory: [erpInv()],
      qtyTolerance: DEFAULT_QTY_TOLERANCE,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'INVENTORY_DRIFT');
    assert.equal(items[0].direction, 'oversell_risk');
    assert.equal(items[0].severity, 'critical');
    assert.equal(items[0].delta, -2);
    assert.match(items[0].messageZh, /超卖风险/);
    assert.equal(counters.inventoryItemsChecked, 1);
  });

  it('flags phantom_stock when ERP qty is lower (delta > 0)', () => {
    const { items } = reconcileInventory({
      shopifyInventory: [shopifyInv({ available: 130 })],
      erpInventory: [erpInv({ available: 120 })],
    });
    assert.equal(items[0].direction, 'phantom_stock');
    assert.equal(items[0].severity, 'warning');
    assert.match(items[0].messageZh, /幽灵库存/);
  });

  it('treats within-tolerance qty deltas as clean', () => {
    const { items } = reconcileInventory({
      shopifyInventory: [shopifyInv({ available: 119 })],
      erpInventory: [erpInv({ available: 120 })],
      qtyTolerance: 2,
    });
    assert.equal(items.length, 0);
  });

  it('counts rows missing on either side as unverifiable', () => {
    const { counters } = reconcileInventory({
      shopifyInventory: [shopifyInv(), shopifyInv({ inventoryItemId: '999', sku: 'GHOST' })],
      erpInventory: [erpInv()],
    });
    assert.equal(counters.inventoryItemsChecked, 2);
    assert.equal(counters.inventoryUnverifiable, 1);
    assert.equal(counters.inventoryErpRowsWithoutShopifyData, 0);
  });

  it('pairs by SKU when the Shopify row has no inventory item id', () => {
    const { items, counters } = reconcileInventory({
      shopifyInventory: [shopifyInv({ inventoryItemId: '' })],
      erpInventory: [erpInv()],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'INVENTORY_DRIFT');
    assert.equal(items[0].orderKey, 'HOOD-BLK-M');
    assert.equal(counters.inventoryUnverifiable, 0);
  });

  it('ID pairing still beats SKU pairing when both are present', () => {
    const { items } = reconcileInventory({
      shopifyInventory: [shopifyInv({ sku: 'DIFFERENT-SKU' })],
      erpInventory: [erpInv({ inventoryItemId: '41575223456781', sku: 'HOOD-BLK-M' })],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].orderKey, 'HOOD-BLK-M'); // matched by id, not by the differing SKU
  });
});
