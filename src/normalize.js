/**
 * Header mapping + row normalization for Shopify / ERP reconciliation CSVs.
 *
 * The ERP side mirrors the bilingual alias table of the production sync engine
 * so that the same CSV exports reconcile to the same results.
 */

/** Canonical ERP order/inventory column aliases (key = canonical field name). */
export const ERP_FIELD_ALIASES = {
  orderId: ['order_id', 'orderid', 'order_no', 'order_no.', 'orderno', '订单号', '订单编号', '单号', 'erp单号', 'id'],
  orderNumber: ['order_number', 'order_no', '平台单号', 'shopify单号', 'shopify订单号'],
  total: ['total', 'amount', 'total_price', 'paid_amount', '订单金额', '金额', '实付金额'],
  currency: ['currency', '币种', '货币'],
  status: ['status', '订单状态', '状态'],
  date: ['date', 'created_at', 'order_date', 'orderdate', '下单时间', '日期', '订单日期'],
  sku: ['sku', '商品编码', '货号', '款号'],
  available: ['available', 'on hand', 'onhand', 'qty', 'quantity', '库存', '库存数量', '可用库存', '数量'],
  inventoryItemId: ['inventory_item_id', 'inventoryitemid', '库存项目id', '库存项id'],
};

/** Shopify order export CSV column aliases (canonical keys, same as ERP side). */
export const SHOPIFY_ORDER_ALIASES = {
  orderId: ['name', 'order name', '订单号', '单号', 'order_id', 'orderid', 'id'],
  orderNumber: ['order_number', '平台单号', 'shopify单号', 'shopify订单号'],
  total: ['total', 'total price', '订单金额', '金额', '实付金额'],
  currency: ['currency', '币种', '货币'],
  status: ['financial status', 'fulfillment status', 'status', '订单状态', '状态'],
  date: ['created at', 'created_at', 'date', '下单时间', '日期', '订单日期'],
  cancelledAt: ['cancelled at', 'cancelled_at', '取消时间'],
};

/** Shopify inventory export CSV column aliases. */
export const SHOPIFY_INVENTORY_ALIASES = {
  sku: ['sku', '商品编码', '货号', '款号'],
  available: ['available', 'on hand', 'onhand', 'qty', 'quantity', '库存', '库存数量', '可用库存', '数量'],
  inventoryItemId: ['inventory_item_id', 'inventoryitemid', '库存项目id', '库存项id'],
};

export class ReconcileValidationError extends Error {
  constructor(message, code = 'RECONCILE_VALIDATION_ERROR', extra = {}) {
    super(message);
    this.name = 'ReconcileValidationError';
    this.code = code;
    this.extra = extra;
  }
}

/** Strict-ish number parse (same semantics as the production sync engine). */
export function toFiniteNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** Lenient number parsing: tolerates thousands separators, currency symbols, whitespace. */
export function toAmount(value) {
  if (value === undefined || value === null) return null;
  const cleaned = String(value).trim().replace(/[^\d.,-]/g, '').replace(/,/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** Order key normalization: trim, strip leading `#`, drop whitespace, lowercase. */
export function normalizeOrderKey(value) {
  return String(value ?? '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function normalizeHeaderKey(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

export function looksCancelled(statusText) {
  return /cancel|void|refun|取消|作废|退款/i.test(String(statusText || ''));
}

function utcDayKey(dateInput) {
  const date = dateInput ? new Date(dateInput) : new Date();
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return safe.toISOString().slice(0, 10);
}

function parseErpDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return null;
  return utcDayKey(new Date(parsed));
}

/**
 * Resolve CSV column indexes. Explicit `fieldMap` (canonical → CSV header)
 * wins; otherwise bilingual alias matching applies. Returns the mapping plus
 * a human-readable resolution report for diagnostics.
 */
export function mapErpHeaders(headers, fieldMap, { kind = 'orders' } = {}) {
  const normalizedHeaders = (Array.isArray(headers) ? headers : []).map(normalizeHeaderKey);
  const headerToIndex = new Map();
  normalizedHeaders.forEach((h, idx) => {
    if (!headerToIndex.has(h)) headerToIndex.set(h, idx);
  });

  const resolve = (canonical) => {
    const explicit = fieldMap && typeof fieldMap === 'object' ? fieldMap[canonical] : undefined;
    if (explicit !== undefined && explicit !== null && explicit !== '') {
      const idx = headerToIndex.get(normalizeHeaderKey(explicit));
      if (idx !== undefined) return { index: idx, via: 'fieldMap' };
    }
    const direct = headerToIndex.get(normalizeHeaderKey(canonical));
    if (direct !== undefined) return { index: direct, via: 'alias' };
    for (const aliasName of ERP_FIELD_ALIASES[canonical] || []) {
      const idx = headerToIndex.get(normalizeHeaderKey(aliasName));
      if (idx !== undefined) return { index: idx, via: 'alias' };
    }
    return { index: null, via: null };
  };

  // Inventory rows need an available-quantity column plus at least one item
  // key: either an inventory item id or a SKU (SKU-only ERP exports are valid).
  const required = kind === 'inventory' ? ['available'] : ['orderId', 'total'];
  const mapping = {};
  const report = {};
  for (const canonical of Object.keys(ERP_FIELD_ALIASES)) {
    const resolved = resolve(canonical);
    mapping[canonical] = resolved.index;
    report[canonical] = resolved;
  }

  const missing = required.filter((canonical) => mapping[canonical] === null);
  if (kind === 'inventory' && mapping.inventoryItemId === null && mapping.sku === null) {
    missing.push('inventoryItemId');
  }
  if (missing.length > 0) {
    const inventoryHint =
      kind === 'inventory'
        ? ' Inventory reconciliation needs an available-quantity column plus either a SKU or an inventory item id column.'
        : '';
    const inventoryHintZh =
      kind === 'inventory' ? '库存对账需要「可用库存」列，以及「SKU」或「库存项目ID」列之一。' : '';
    throw new ReconcileValidationError(
      `ERP CSV mapping failed: could not locate required column(s) ${missing.join(', ')}.${inventoryHint} Provide a "fieldMap" or rename the headers. Available headers: ${(headers || []).join(' | ')}`,
      'ERP_MAPPING_FAILED',
      {
        missingFields: missing,
        headers,
        message: {
          zh: `ERP 表头映射失败：未找到必需列（${missing.join('、')}）。${inventoryHintZh}请在 fieldMap 中指定列名，或调整表头。当前表头：${(headers || []).join(' | ')}`,
          en: `ERP mapping failed: required column(s) not found (${missing.join(', ')}).${inventoryHint} Pass a fieldMap or adjust headers. Headers seen: ${(headers || []).join(' | ')}`,
        },
      }
    );
  }

  return { mapping, report, required };
}

/** Normalize parsed CSV rows into ERP order records. */
export function normalizeErpOrderRows(headers, rows, fieldMap, { kind = 'orders' } = {}) {
  const { mapping } = mapErpHeaders(headers, fieldMap, { kind });
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const orderId = mapping.orderId !== null ? String(row[mapping.orderId] ?? '').trim() : '';
    if (!orderId) continue; // skip blank rows
    const orderNumber = mapping.orderNumber !== null ? String(row[mapping.orderNumber] ?? '').trim() : '';
    const totalRaw = mapping.total !== null ? String(row[mapping.total] ?? '').trim() : '';
    const total = toAmount(totalRaw);
    const keys = Array.from(
      new Set([normalizeOrderKey(orderId), normalizeOrderKey(orderNumber)].filter(Boolean))
    );
    out.push({
      displayId: orderId,
      keys,
      total,
      currency: mapping.currency !== null ? String(row[mapping.currency] ?? '').trim().toUpperCase() : '',
      status: mapping.status !== null ? String(row[mapping.status] ?? '').trim() : '',
      cancelled: looksCancelled(mapping.status !== null ? row[mapping.status] : ''),
      day: mapping.date !== null ? parseErpDate(row[mapping.date]) : null,
    });
  }
  return out;
}

/** Normalize parsed CSV rows into ERP inventory records. */
export function normalizeErpInventoryRows(headers, rows, fieldMap) {
  const { mapping } = mapErpHeaders(headers, fieldMap, { kind: 'inventory' });
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const inventoryItemId = mapping.inventoryItemId !== null ? String(row[mapping.inventoryItemId] ?? '').trim() : '';
    const sku = mapping.sku !== null ? String(row[mapping.sku] ?? '').trim() : '';
    if (!inventoryItemId && !sku) continue;
    out.push({
      inventoryItemId,
      sku,
      available: mapping.available !== null ? toFiniteNumber(String(row[mapping.available] ?? '').trim()) : null,
    });
  }
  return out;
}

function resolveColumnIndex(headers, canonical, aliases, fieldMap) {
  const normalized = (Array.isArray(headers) ? headers : []).map(normalizeHeaderKey);
  const indexOf = (name) => normalized.indexOf(normalizeHeaderKey(name));
  const explicit = fieldMap && typeof fieldMap === 'object' ? fieldMap[canonical] : undefined;
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    const idx = indexOf(explicit);
    if (idx !== -1) return idx;
    throw new ReconcileValidationError(
      `field-map 指定的列「${explicit}」（${canonical}）在表头中不存在。实际表头：${(headers || []).join(' | ')}`,
      'FIELD_MAP_COLUMN_MISSING',
      { canonical, explicit, headers }
    );
  }
  const direct = indexOf(canonical);
  if (direct !== -1) return direct;
  for (const alias of aliases[canonical] || []) {
    const idx = indexOf(alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

/** Normalize a Shopify order export CSV into reconciliation order snapshots. */
export function normalizeShopifyOrderRows(headers, dataRows, fieldMap = {}) {
  const mapping = {
    orderId: resolveColumnIndex(headers, 'orderId', SHOPIFY_ORDER_ALIASES, fieldMap),
    orderNumber: resolveColumnIndex(headers, 'orderNumber', SHOPIFY_ORDER_ALIASES, fieldMap),
    total: resolveColumnIndex(headers, 'total', SHOPIFY_ORDER_ALIASES, fieldMap),
    currency: resolveColumnIndex(headers, 'currency', SHOPIFY_ORDER_ALIASES, fieldMap),
    status: resolveColumnIndex(headers, 'status', SHOPIFY_ORDER_ALIASES, fieldMap),
    date: resolveColumnIndex(headers, 'date', SHOPIFY_ORDER_ALIASES, fieldMap),
    cancelledAt: resolveColumnIndex(headers, 'cancelledAt', SHOPIFY_ORDER_ALIASES, fieldMap),
  };
  if (mapping.orderId === -1) {
    throw new ReconcileValidationError(
      `Shopify 订单 CSV 表头映射失败：未找到订单号列（尝试了 name/订单号 等别名）。实际表头：${(headers || []).join(' | ')}`,
      'SHOPIFY_ORDER_MAPPING_FAILED',
      { headers }
    );
  }
  const out = [];
  for (const row of dataRows) {
    const orderId = String(row[mapping.orderId] ?? '').trim();
    if (!orderId) continue;
    const orderNumber =
      mapping.orderNumber !== -1 ? String(row[mapping.orderNumber] ?? '').trim() : '';
    const cancelledAt =
      mapping.cancelledAt !== -1 ? String(row[mapping.cancelledAt] ?? '').trim() : '';
    const statusText = mapping.status !== -1 ? String(row[mapping.status] ?? '').trim() : '';
    out.push({
      id: '',
      name: orderId,
      keys: Array.from(
        new Set([normalizeOrderKey(orderId), normalizeOrderKey(orderNumber)].filter(Boolean))
      ),
      totalPrice: mapping.total !== -1 ? toAmount(row[mapping.total]) : null,
      currency: mapping.currency !== -1 ? String(row[mapping.currency] ?? '').trim().toUpperCase() : '',
      financialStatus: statusText,
      cancelledAt: cancelledAt || (looksCancelled(statusText) ? 'status:cancelled' : null),
      createdAt: mapping.date !== -1 ? String(row[mapping.date] ?? '').trim() : '',
    });
  }
  return { orders: out, mapping };
}

/** Normalize a Shopify inventory export CSV into reconciliation inventory snapshots. */
export function normalizeShopifyInventoryRows(headers, dataRows, fieldMap = {}) {
  const mapping = {
    sku: resolveColumnIndex(headers, 'sku', SHOPIFY_INVENTORY_ALIASES, fieldMap),
    available: resolveColumnIndex(headers, 'available', SHOPIFY_INVENTORY_ALIASES, fieldMap),
    inventoryItemId: resolveColumnIndex(headers, 'inventoryItemId', SHOPIFY_INVENTORY_ALIASES, fieldMap),
  };
  if (mapping.sku === -1 && mapping.inventoryItemId === -1) {
    throw new ReconcileValidationError(
      `Shopify 库存 CSV 表头映射失败：未找到 SKU 或库存项目ID 列。实际表头：${(headers || []).join(' | ')}`,
      'SHOPIFY_INVENTORY_MAPPING_FAILED',
      { headers }
    );
  }
  const out = [];
  for (const row of dataRows) {
    const inventoryItemId =
      mapping.inventoryItemId !== -1 ? String(row[mapping.inventoryItemId] ?? '').trim() : '';
    const sku = mapping.sku !== -1 ? String(row[mapping.sku] ?? '').trim() : '';
    if (!inventoryItemId && !sku) continue;
    out.push({
      inventoryItemId,
      sku,
      available: mapping.available !== -1 ? toFiniteNumber(String(row[mapping.available] ?? '').trim()) : null,
      locationId: '',
    });
  }
  return { entries: out, mapping };
}

/**
 * reconcileInventory only pairs rows by inventoryItemId; for SKU-only exports,
 * backfill inventoryItemId from the other side's unique SKU→ID mapping.
 */
export function adoptInventoryItemIds(shopifyEntries, erpRows) {
  const warnings = [];
  const buildSkuToId = (rows, label) => {
    const map = new Map();
    for (const row of rows) {
      if (!row.sku || !row.inventoryItemId) continue;
      if (map.has(row.sku) && map.get(row.sku) !== row.inventoryItemId) {
        warnings.push(`${label} 中 SKU「${row.sku}」对应多个库存项目ID，无法自动配对`);
        map.delete(row.sku);
        map.set(`${row.sku}__ambiguous`, true);
        continue;
      }
      map.set(row.sku, row.inventoryItemId);
    }
    return map;
  };
  const erpSkuToId = buildSkuToId(erpRows, 'ERP 库存 CSV');
  const shopifySkuToId = buildSkuToId(shopifyEntries, 'Shopify 库存 CSV');
  // A SKU present on both sides can still pair by SKU in reconcileInventory,
  // so only warn when the other side has no such row at all.
  const erpSkuSet = new Set(erpRows.map((r) => r.sku).filter(Boolean));
  const shopifySkuSet = new Set(shopifyEntries.map((e) => e.sku).filter(Boolean));
  for (const entry of shopifyEntries) {
    if (entry.inventoryItemId) continue;
    const adopted = erpSkuToId.get(entry.sku);
    if (adopted) entry.inventoryItemId = adopted;
    else if (!erpSkuSet.has(entry.sku)) warnings.push(`Shopify 库存行 SKU「${entry.sku}」无库存项目ID，且 ERP 侧无同 SKU 可配对，该行无法参与对账`);
  }
  for (const row of erpRows) {
    if (row.inventoryItemId) continue;
    const adopted = shopifySkuToId.get(row.sku);
    if (adopted) row.inventoryItemId = adopted;
    else if (!shopifySkuSet.has(row.sku)) warnings.push(`ERP 库存行 SKU「${row.sku}」无库存项目ID，且 Shopify 侧无同 SKU 可配对，该行无法参与对账`);
  }
  return warnings;
}
