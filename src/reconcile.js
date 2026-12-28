/**
 * Order & inventory reconciliation core (漏单 / 多单 / 金额不一致 / 库存漂移).
 *
 * Logic is kept line-for-line identical to the production sync engine so that
 * the same inputs always produce the same discrepancies. Pure functions only —
 * no network, no storage, no environment coupling.
 */

export const DEFAULT_AMOUNT_TOLERANCE = 0.01;
export const DEFAULT_QTY_TOLERANCE = 0;

function messagePair(zh, en) {
  return { messageZh: zh, messageEn: en };
}

function orderDisplayName(order) {
  return order?.name || (order?.id ? `#${order.id}` : '(unknown)');
}

function erpDisplayName(erpRow) {
  return erpRow?.displayId || '(unknown)';
}

function actionPair(type, context = {}) {
  switch (type) {
    case 'MISSING_IN_ERP':
      return messagePair(
        `在 ERP 中补录 Shopify 订单 ${context.order}（金额 ${context.amount}），并与物流面单/发货信息核对后同步。`,
        `Backfill Shopify order ${context.order} (amount ${context.amount}) into the ERP, then reconcile shipping labels/fulfillment info.`
      );
    case 'MISSING_IN_SHOPIFY':
      return messagePair(
        `核对 ERP 单据 ${context.order} 是否为手工单/重复导入；确认后从 ERP 移除或在 Shopify 中定位关联订单。`,
        `Verify whether ERP document ${context.order} is a manual/duplicate entry; remove it from the ERP or locate the related Shopify order.`
      );
    case 'AMOUNT_MISMATCH':
      return messagePair(
        `核对订单 ${context.order} 双边金额差异（Shopify ${context.shopifyAmount} vs ERP ${context.erpAmount}），确认退款/折扣/汇率后修正 ERP。`,
        `Reconcile order ${context.order} amounts (Shopify ${context.shopifyAmount} vs ERP ${context.erpAmount}); confirm refunds/discounts/FX, then correct the ERP.`
      );
    case 'INVENTORY_DRIFT':
      return messagePair(
        `库存项目 ${context.item} 双边库存不一致（Shopify ${context.shopifyQty} vs ERP ${context.erpQty}），${context.direction === 'oversell_risk' ? 'ERP 偏多，存在超卖风险，请优先处理' : '存在幽灵库存，请盘点后同步'}。`,
        `Inventory item ${context.item} diverges (Shopify ${context.shopifyQty} vs ERP ${context.erpQty}); ${context.direction === 'oversell_risk' ? 'ERP is higher — oversell risk, prioritize' : 'phantom stock detected — cycle-count and resync'}.`
      );
    default:
      return messagePair('人工核对该差异并修正。', 'Review this discrepancy manually and correct it.');
  }
}

/**
 * Diff Shopify order snapshots against normalized ERP order rows.
 * windowStart (UTC day key) filters unmatched ERP rows that predate the
 * observed Shopify window; pass null in offline one-shot runs.
 */
export function reconcileOrders({ shopifyOrders, erpOrders, windowStart, amountTolerance = DEFAULT_AMOUNT_TOLERANCE } = {}) {
  const items = [];
  const counters = {
    shopifyOrders: shopifyOrders.length,
    erpOrders: erpOrders.length,
    cancelledSkipped: 0,
    unverifiable: 0,
    erpOutsideWindow: 0,
  };

  const erpByKey = new Map();
  for (const row of erpOrders) {
    for (const key of row.keys || []) {
      if (!erpByKey.has(key)) erpByKey.set(key, row);
    }
  }
  const matchedErpRows = new Set();

  for (const order of shopifyOrders || []) {
    const erpRow = (order.keys || []).map((k) => erpByKey.get(k)).find(Boolean) || null;
    const cancelledInShopify = Boolean(order.cancelledAt);
    const display = orderDisplayName(order);
    const amountText = order.totalPrice !== null ? `${order.totalPrice} ${order.currency || ''}`.trim() : 'N/A';

    if (cancelledInShopify && !erpRow) {
      counters.cancelledSkipped += 1; // cancelled + absent in ERP needs no action
      continue;
    }

    if (!erpRow) {
      items.push({
        type: 'MISSING_IN_ERP',
        severity: 'critical',
        orderKey: display,
        shopify: {
          id: order.id || '',
          name: order.name || '',
          total: order.totalPrice,
          currency: order.currency || '',
          createdAt: order.createdAt || '',
          cancelledAt: order.cancelledAt || null,
        },
        erp: null,
        ...actionPair('MISSING_IN_ERP', { order: display, amount: amountText }),
      });
      continue;
    }

    matchedErpRows.add(erpRow);

    if (cancelledInShopify && !erpRow.cancelled) {
      items.push({
        type: 'AMOUNT_MISMATCH',
        severity: 'critical',
        orderKey: display,
        reason: 'shopify_cancelled_erp_active',
        shopify: { total: order.totalPrice, currency: order.currency || '', cancelledAt: order.cancelledAt },
        erp: { total: erpRow.total, currency: erpRow.currency, status: erpRow.status, displayId: erpRow.displayId },
        ...actionPair(
          'AMOUNT_MISMATCH',
          {
            order: display,
            shopifyAmount: order.cancelledAt ? `cancelled@${order.cancelledAt}` : amountText,
            erpAmount: erpRow.total !== null ? `${erpRow.total} ${erpRow.currency || ''}`.trim() : 'N/A',
          }
        ),
      });
      continue;
    }

    if (order.totalPrice === null || erpRow.total === null) {
      counters.unverifiable += 1;
      continue;
    }

    const currencyMismatch =
      order.currency && erpRow.currency && order.currency.toUpperCase() !== erpRow.currency.toUpperCase();
    const delta = Math.abs(order.totalPrice - erpRow.total);
    if (delta > amountTolerance || currencyMismatch) {
      items.push({
        type: 'AMOUNT_MISMATCH',
        severity: 'critical',
        orderKey: display,
        reason: currencyMismatch && delta <= amountTolerance ? 'currency_mismatch' : 'amount_delta',
        shopify: { total: order.totalPrice, currency: order.currency || '' },
        erp: { total: erpRow.total, currency: erpRow.currency, displayId: erpRow.displayId },
        delta: Number((order.totalPrice - erpRow.total).toFixed(2)),
        ...actionPair('AMOUNT_MISMATCH', {
          order: display,
          shopifyAmount: `${order.totalPrice} ${order.currency || ''}`.trim(),
          erpAmount: `${erpRow.total} ${erpRow.currency || ''}`.trim(),
        }),
      });
    }
  }

  for (const row of erpOrders) {
    if (matchedErpRows.has(row)) continue;
    if (row.day && windowStart && row.day < windowStart) {
      counters.erpOutsideWindow += 1; // predates the observed Shopify event window
      continue;
    }
    items.push({
      type: 'MISSING_IN_SHOPIFY',
      severity: 'warning',
      orderKey: erpDisplayName(row),
      shopify: null,
      erp: { displayId: row.displayId, total: row.total, currency: row.currency, status: row.status, day: row.day },
      ...actionPair('MISSING_IN_SHOPIFY', { order: erpDisplayName(row) }),
    });
  }

  return { items, counters };
}

/**
 * Diff Shopify inventory snapshots against normalized ERP inventory rows.
 * delta < 0 → ERP shows more stock than Shopify (oversell risk);
 * delta > 0 → phantom stock (ERP lower than Shopify).
 */
export function reconcileInventory({ shopifyInventory, erpInventory, qtyTolerance = DEFAULT_QTY_TOLERANCE } = {}) {
  const items = [];
  const counters = { inventoryItemsChecked: 0, inventoryUnverifiable: 0 };

  const erpByItemId = new Map();
  const erpBySku = new Map();
  for (const row of erpInventory || []) {
    if (row.inventoryItemId && !erpByItemId.has(row.inventoryItemId)) erpByItemId.set(row.inventoryItemId, row);
    if (row.sku && !erpBySku.has(row.sku)) erpBySku.set(row.sku, row);
  }

  const matchedErpRows = new Set();
  for (const entry of shopifyInventory || []) {
    // ID pairing wins; when it misses, fall back to the same-SKU ERP row,
    // never re-matching a row already consumed by an earlier ID pairing.
    let erpRow = erpByItemId.get(entry.inventoryItemId) || null;
    if (!erpRow && entry.sku) {
      const bySku = erpBySku.get(entry.sku);
      if (bySku && !matchedErpRows.has(bySku)) erpRow = bySku;
    }
    counters.inventoryItemsChecked += 1;
    if (!erpRow || erpRow.available === null || entry.available === null) {
      counters.inventoryUnverifiable += 1;
      continue;
    }
    matchedErpRows.add(erpRow);
    const delta = entry.available - erpRow.available;
    if (Math.abs(delta) > qtyTolerance) {
      items.push({
        type: 'INVENTORY_DRIFT',
        severity: delta < 0 ? 'critical' : 'warning',
        orderKey: erpRow.sku || entry.inventoryItemId,
        direction: delta < 0 ? 'oversell_risk' : 'phantom_stock',
        shopify: {
          inventoryItemId: entry.inventoryItemId,
          available: entry.available,
          locationId: entry.locationId || '',
        },
        erp: { sku: erpRow.sku || '', available: erpRow.available },
        delta,
        ...actionPair('INVENTORY_DRIFT', {
          item: erpRow.sku || entry.inventoryItemId,
          shopifyQty: entry.available,
          erpQty: erpRow.available,
          direction: delta < 0 ? 'oversell_risk' : 'phantom_stock',
        }),
      });
    }
  }

  // Count unmatched ERP input rows as-is (deduped by identity) — not just
  // erpByItemId, which would drop SKU-only ERP rows from the tally.
  counters.inventoryErpRowsWithoutShopifyData = Array.from(new Set(erpInventory || [])).filter(
    (r) => !matchedErpRows.has(r)
  ).length;

  return { items, counters };
}
