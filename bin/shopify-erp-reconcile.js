#!/usr/bin/env node
/**
 * shopify-erp-reconcile — offline Shopify × ERP reconciliation CLI.
 *
 * Diffs a Shopify export CSV against an ERP export CSV (orders and/or
 * inventory) entirely on your machine: no network, no uploads, no external
 * dependencies. Produces a diff-detail CSV plus a Chinese P1–P4 graded
 * Markdown report with handling recommendations.
 *
 * Usage:
 *   node bin/shopify-erp-reconcile.js --help
 *   node bin/shopify-erp-reconcile.js \
 *     --shopify-orders shopify-orders.csv --erp-orders erp-orders.csv \
 *     --shopify-inventory shopify-inventory.csv --erp-inventory erp-inventory.csv \
 *     [--field-map field-map.json] [--out ./reconcile-output] \
 *     [--amount-tolerance 0.01] [--qty-tolerance 0]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  parseCsvText,
  mapErpHeaders,
  normalizeErpOrderRows,
  normalizeErpInventoryRows,
  normalizeShopifyOrderRows,
  normalizeShopifyInventoryRows,
  adoptInventoryItemIds,
  toAmount,
  reconcileOrders,
  reconcileInventory,
  buildDiffRows,
  renderDiffCsv,
  renderMarkdownReport,
  DEFAULT_AMOUNT_TOLERANCE,
  DEFAULT_QTY_TOLERANCE,
} from '../src/index.js';

export const HELP_TEXT = `shopify-erp-reconcile — Shopify × ERP 离线对账 CLI（100% 本地运行，零依赖）

用法：
  shopify-erp-reconcile \\
    --shopify-orders <shopify订单CSV> --erp-orders <ERP订单CSV> \\
    [--shopify-inventory <shopify库存CSV> --erp-inventory <ERP库存CSV>] \\
    [--field-map <映射.json>] [--out <输出目录>] \\
    [--amount-tolerance <金额容差>] [--qty-tolerance <数量容差>]

参数：
  --shopify-orders     Shopify 后台导出的订单 CSV（请先脱敏：删除买家姓名/电话/地址/邮箱等 PII 列）
  --erp-orders         ERP 导出的订单 CSV（订单号、金额列为必需）
  --shopify-inventory  Shopify 库存 CSV（SKU 或库存项目ID + 可用库存列）
  --erp-inventory      ERP 库存 CSV（SKU/库存项目ID + 可用库存列）
  --field-map          JSON 文件：{"orders": {"orderId": "Name"}, "inventory": {"available": "On hand"}}
                       显式列名映射优先，未指定的列走内置中英文别名自动匹配
  --out                输出目录（默认 ./reconcile-output-<时间戳>/）
  --amount-tolerance   金额对账容差（默认 ${DEFAULT_AMOUNT_TOLERANCE}）
  --qty-tolerance      库存数量容差（默认 ${DEFAULT_QTY_TOLERANCE}）
  --help               显示本说明

输出：
  reconcile-diff-details.csv   差异明细 CSV（含 P1–P4 严重度与双语建议动作）
  reconcile-diff-report.md     中文差异分级与处理建议 Markdown 报告

严重度分级：
  P1 critical：漏单；金额不一致（币种不一致 / Shopify 已取消 ERP 仍有效 / |差额|>=100）；超卖风险 |差异|>=10
  P2 high：金额不一致（普通差额）；超卖风险 |差异|<10；多单
  P3 medium：幽灵库存（ERP 偏少）
  P4 low：保留级（容差内差异已被过滤，不产生）
`;

function fail(message) {
  throw new Error(`[shopify-erp-reconcile] ${message}`);
}

function readCsvFile(filePath, label) {
  if (!filePath) fail(`缺少输入文件：${label}`);
  if (!fs.existsSync(filePath)) fail(`${label} 文件不存在：${filePath}`);
  const text = fs.readFileSync(filePath, 'utf8');
  if (!text.trim()) fail(`${label} 文件为空：${filePath}`);
  const rows = parseCsvText(text);
  if (rows.length < 2) fail(`${label} CSV 只有表头没有数据行：${filePath}`);
  return { headers: rows[0], dataRows: rows.slice(1) };
}

function collectRowWarnings({ dataRows, mapping, label, kind }) {
  const warnings = [];
  const idIdx = kind === 'orders' ? mapping.orderId : null;
  const invIdIdx = kind === 'inventory' ? mapping.inventoryItemId : null;
  const skuIdx = kind === 'inventory' ? mapping.sku : null;
  const totalIdx = kind === 'orders' ? mapping.total : mapping.available;
  dataRows.forEach((row, i) => {
    const lineNo = i + 2; // 表头是第 1 行
    const rawId =
      kind === 'orders'
        ? String(row[idIdx] ?? '').trim()
        : `${String(row[invIdIdx] ?? '').trim()}${String(row[skuIdx] ?? '').trim()}`;
    if (!rawId) {
      warnings.push(`${label} 第 ${lineNo} 行：缺少${kind === 'orders' ? '订单号' : '库存项目ID/SKU'}，已跳过`);
      return;
    }
    if (totalIdx !== null && totalIdx !== undefined && totalIdx !== -1) {
      const raw = String(row[totalIdx] ?? '').trim();
      if (raw !== '' && toAmount(raw) === null) {
        warnings.push(`${label} 第 ${lineNo} 行：${kind === 'orders' ? '金额' : '库存数量'}「${raw}」不是合法数字，按空值处理`);
      }
    }
  });
  return warnings;
}

function parseArgs(argv) {
  const args = {
    shopifyOrders: null,
    erpOrders: null,
    shopifyInventory: null,
    erpInventory: null,
    fieldMap: null,
    out: null,
    amountTolerance: DEFAULT_AMOUNT_TOLERANCE,
    qtyTolerance: DEFAULT_QTY_TOLERANCE,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) fail(`参数 ${arg} 缺少值`);
      return argv[i];
    };
    switch (arg) {
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--shopify-orders':
        args.shopifyOrders = next();
        break;
      case '--erp-orders':
        args.erpOrders = next();
        break;
      case '--shopify-inventory':
        args.shopifyInventory = next();
        break;
      case '--erp-inventory':
        args.erpInventory = next();
        break;
      case '--field-map':
        args.fieldMap = next();
        break;
      case '--out':
        args.out = next();
        break;
      case '--amount-tolerance':
        args.amountTolerance = Number(next());
        break;
      case '--qty-tolerance':
        args.qtyTolerance = Number(next());
        break;
      default:
        fail(`未知参数：${arg}（用 --help 查看用法）`);
    }
  }
  if (!args.help) {
    const hasOrders = Boolean(args.shopifyOrders || args.erpOrders);
    const hasInventory = Boolean(args.shopifyInventory || args.erpInventory);
    if (!hasOrders && !hasInventory) fail('请至少提供一对输入：--shopify-orders/--erp-orders 或 --shopify-inventory/--erp-inventory');
    if (hasOrders && (!args.shopifyOrders || !args.erpOrders)) {
      fail('订单对账需要同时提供 --shopify-orders 和 --erp-orders');
    }
    if (hasInventory && (!args.shopifyInventory || !args.erpInventory)) {
      fail('库存对账需要同时提供 --shopify-inventory 和 --erp-inventory');
    }
    if (!Number.isFinite(args.amountTolerance) || args.amountTolerance < 0) {
      fail('--amount-tolerance 必须是非负数字');
    }
    if (!Number.isFinite(args.qtyTolerance) || args.qtyTolerance < 0) {
      fail('--qty-tolerance 必须是非负数字');
    }
  }
  return args;
}

function loadFieldMap(filePath) {
  if (!filePath) return { orders: {}, inventory: {} };
  if (!fs.existsSync(filePath)) fail(`field-map 文件不存在：${filePath}`);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    fail(`field-map 不是合法 JSON：${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('field-map 必须是 JSON 对象，形如 {"orders": {"orderId": "Name"}}');
  }
  const known = new Set(['orderId', 'orderNumber', 'total', 'currency', 'status', 'date', 'cancelledAt', 'sku', 'available', 'inventoryItemId']);
  const orders = { ...(parsed.orders && typeof parsed.orders === 'object' ? parsed.orders : {}) };
  const inventory = {
    ...(parsed.inventory && typeof parsed.inventory === 'object' ? parsed.inventory : {}),
  };
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'orders' || key === 'inventory') continue;
    if (!known.has(key)) fail(`field-map 含未知列名「${key}」，可选：${Array.from(known).join(', ')}`);
    if (!(key in orders) && ['orderId', 'orderNumber', 'total', 'currency', 'status', 'date', 'cancelledAt'].includes(key)) orders[key] = value;
    if (!(key in inventory) && ['sku', 'available', 'inventoryItemId'].includes(key)) inventory[key] = value;
  }
  return { orders, inventory };
}

/** Pure reconciliation pipeline: args object → graded rows + counters + warnings. */
export function runReconcile(args) {
  const fieldMaps = loadFieldMap(args.fieldMap);
  const warnings = [];
  const inputs = [];
  let orderItems = [];
  let inventoryItems = [];
  const counters = {};

  if (args.shopifyOrders) {
    inputs.push(`Shopify订单=${args.shopifyOrders}`, `ERP订单=${args.erpOrders}`);
    const shopifyCsv = readCsvFile(args.shopifyOrders, 'Shopify 订单 CSV');
    const erpCsv = readCsvFile(args.erpOrders, 'ERP 订单 CSV');
    const probe = mapErpHeaders(erpCsv.headers, fieldMaps.orders, { kind: 'orders' });
    warnings.push(
      ...collectRowWarnings({
        dataRows: erpCsv.dataRows,
        mapping: probe.mapping,
        label: 'ERP 订单 CSV',
        kind: 'orders',
      })
    );
    const { orders: shopifyOrders } = normalizeShopifyOrderRows(
      shopifyCsv.headers,
      shopifyCsv.dataRows,
      fieldMaps.orders
    );
    const erpOrders = normalizeErpOrderRows(erpCsv.headers, erpCsv.dataRows, fieldMaps.orders, {
      kind: 'orders',
    });
    // 离线一次性体检不设时间窗：windowStart=null，所有未配对 ERP 单据都会列为多单。
    const result = reconcileOrders({
      shopifyOrders,
      erpOrders,
      windowStart: null,
      amountTolerance: args.amountTolerance,
    });
    orderItems = result.items;
    counters.orders = result.counters;
  }

  if (args.shopifyInventory) {
    inputs.push(`Shopify库存=${args.shopifyInventory}`, `ERP库存=${args.erpInventory}`);
    const shopifyCsv = readCsvFile(args.shopifyInventory, 'Shopify 库存 CSV');
    const erpCsv = readCsvFile(args.erpInventory, 'ERP 库存 CSV');
    const probe = mapErpHeaders(erpCsv.headers, fieldMaps.inventory, { kind: 'inventory' });
    warnings.push(
      ...collectRowWarnings({
        dataRows: erpCsv.dataRows,
        mapping: probe.mapping,
        label: 'ERP 库存 CSV',
        kind: 'inventory',
      })
    );
    const { entries: shopifyEntries } = normalizeShopifyInventoryRows(
      shopifyCsv.headers,
      shopifyCsv.dataRows,
      fieldMaps.inventory
    );
    const erpRows = normalizeErpInventoryRows(erpCsv.headers, erpCsv.dataRows, fieldMaps.inventory);
    warnings.push(...adoptInventoryItemIds(shopifyEntries, erpRows));
    const result = reconcileInventory({
      shopifyInventory: shopifyEntries,
      erpInventory: erpRows,
      qtyTolerance: args.qtyTolerance,
    });
    inventoryItems = result.items;
    counters.inventory = result.counters;
  }

  const rows = buildDiffRows({ orderItems, inventoryItems });
  const options = { amountTolerance: args.amountTolerance, qtyTolerance: args.qtyTolerance };
  return { rows, counters, warnings, inputs, options };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const result = runReconcile(args);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const outDir = path.resolve(args.out || `./reconcile-output-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });

  const diffCsvPath = path.join(outDir, 'reconcile-diff-details.csv');
  const reportMdPath = path.join(outDir, 'reconcile-diff-report.md');
  fs.writeFileSync(diffCsvPath, renderDiffCsv(result.rows), 'utf8');
  fs.writeFileSync(
    reportMdPath,
    renderMarkdownReport({
      rows: result.rows,
      counters: result.counters,
      warnings: result.warnings,
      inputs: result.inputs,
      options: result.options,
    }),
    'utf8'
  );

  const counts = result.rows.reduce((acc, r) => {
    acc[r.severity] = (acc[r.severity] || 0) + 1;
    return acc;
  }, {});
  process.stdout.write(`差异明细 CSV：${diffCsvPath}\n`);
  process.stdout.write(`分级报告 Markdown：${reportMdPath}\n`);
  process.stdout.write(
    `共 ${result.rows.length} 条差异（critical ${counts.critical || 0} / high ${counts.high || 0} / medium ${counts.medium || 0}）。\n`
  );
  for (const w of result.warnings) process.stderr.write(`警告：${w}\n`);
  return 0;
}

const isDirectRun =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    process.exit(main());
  } catch (err) {
    const zh = err?.extra?.message?.zh;
    process.stderr.write(`错误：${zh ? `${zh}（${err.message}）` : err.message}\n`);
    process.exit(1);
  }
}
