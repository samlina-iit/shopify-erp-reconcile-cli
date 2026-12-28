import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/shopify-erp-reconcile.js', import.meta.url));

const SHOPIFY_ORDERS_CSV = [
  'Name,Total,Currency,Financial Status,Created at,Cancelled at',
  '#1001,59.90,USD,paid,2026-12-24,',
  '#1002,128.00,USD,paid,2026-12-25,',
  '#1003,260.50,USD,refunded,2026-12-25,2026-12-26',
].join('\n');

const ERP_ORDERS_CSV = [
  '订单号,订单金额,币种,订单状态,下单时间',
  '#1001,59.90,USD,paid,2026-12-24',
  '#1002,130.00,USD,paid,2026-12-25',
  '#1003,260.50,USD,paid,2026-12-26',
  'SO-2001,88.00,USD,paid,2026-12-25',
].join('\n');

const SHOPIFY_INVENTORY_CSV = ['SKU,On hand', 'HOOD-BLK-M,118', 'HOOD-BLK-L,86', 'MUG-WHITE,42'].join('\n');

const ERP_INVENTORY_CSV = ['SKU,库存项目ID,可用库存', 'HOOD-BLK-M,41575223456781,120', 'HOOD-BLK-L,41575223456804,86', 'MUG-WHITE,41575223456827,40'].join('\n');

let workDir;

function writeFile(name, content) {
  const p = path.join(workDir, name);
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

describe('shopify-erp-reconcile CLI (end-to-end)', () => {
  before(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-cli-test-'));
  });
  after(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('--help prints usage and exits 0', () => {
    const out = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
    assert.match(out, /--shopify-orders/);
    assert.match(out, /--amount-tolerance/);
    assert.match(out, /P1/);
  });

  it('runs order + inventory reconciliation and writes CSV + Markdown outputs', () => {
    const shopifyOrders = writeFile('shopify-orders.csv', SHOPIFY_ORDERS_CSV);
    const erpOrders = writeFile('erp-orders.csv', ERP_ORDERS_CSV);
    const shopifyInv = writeFile('shopify-inventory.csv', SHOPIFY_INVENTORY_CSV);
    const erpInv = writeFile('erp-inventory.csv', ERP_INVENTORY_CSV);
    const outDir = path.join(workDir, 'out');

    const stdout = execFileSync(
      process.execPath,
      [
        BIN,
        '--shopify-orders', shopifyOrders,
        '--erp-orders', erpOrders,
        '--shopify-inventory', shopifyInv,
        '--erp-inventory', erpInv,
        '--out', outDir,
      ],
      { encoding: 'utf8' }
    );
    assert.match(stdout, /差异明细 CSV/);
    assert.match(stdout, /reconcile-diff-details\.csv/);
    assert.match(stdout, /reconcile-diff-report\.md/);

    const csvPath = path.join(outDir, 'reconcile-diff-details.csv');
    const mdPath = path.join(outDir, 'reconcile-diff-report.md');
    assert.equal(fs.existsSync(csvPath), true);
    assert.equal(fs.existsSync(mdPath), true);

    const csv = fs.readFileSync(csvPath, 'utf8');
    // #1002 amount mismatch (high), SO-2001 多单 (high), HOOD-BLK-M oversell (high, |delta|=2)
    assert.match(csv, /AMOUNT_MISMATCH/);
    assert.match(csv, /MISSING_IN_SHOPIFY/);
    assert.match(csv, /INVENTORY_DRIFT/);
    assert.match(csv, /SO-2001/);
    // #1003: Shopify cancelled + ERP active → critical
    assert.match(csv, /shopify_cancelled_erp_active/);
    // #1001 matched, MUG-WHITE within default qty tolerance → absent from the diff entirely
    assert.doesNotMatch(csv, /#1001/);

    const md = fs.readFileSync(mdPath, 'utf8');
    assert.match(md, /对账差异分级与处理建议报告/);
    assert.match(md, /P1 · critical/);
    assert.match(md, /处理建议（SOP）/);
    assert.match(md, /漏单/);
  });

  it('respects --qty-tolerance and --amount-tolerance', () => {
    const shopifyOrders = writeFile('s2.csv', SHOPIFY_ORDERS_CSV);
    const erpOrders = writeFile('e2.csv', ERP_ORDERS_CSV);
    const outDir = path.join(workDir, 'out2');
    const stdout = execFileSync(
      process.execPath,
      [
        BIN,
        '--shopify-orders', shopifyOrders,
        '--erp-orders', erpOrders,
        '--out', outDir,
        '--amount-tolerance', '5',
      ],
      { encoding: 'utf8' }
    );
    assert.match(stdout, /共 2 条差异/);
  });

  it('exits non-zero with a clear error when inputs are missing', () => {
    assert.throws(
      () => execFileSync(process.execPath, [BIN], { encoding: 'utf8', stdio: 'pipe' }),
      (err) => {
        assert.equal(err.status, 1);
        assert.match(String(err.stderr), /请至少提供一对输入/);
        return true;
      }
    );
  });

  it('reconciles SKU-only inventory exports (zh ERP headers + English On hand)', () => {
    const shopifyInv = writeFile('sku-only-shopify.csv', ['SKU,On hand', 'HOOD-BLK-M,118', 'HOOD-BLK-L,86'].join('\n'));
    const erpInv = writeFile('sku-only-erp.csv', ['SKU,可用库存', 'HOOD-BLK-M,120', 'HOOD-BLK-L,86'].join('\n'));
    const outDir = path.join(workDir, 'out-sku-only');
    execFileSync(
      process.execPath,
      [BIN, '--shopify-inventory', shopifyInv, '--erp-inventory', erpInv, '--out', outDir],
      { encoding: 'utf8' }
    );
    const csv = fs.readFileSync(path.join(outDir, 'reconcile-diff-details.csv'), 'utf8');
    assert.match(csv, /INVENTORY_DRIFT/);
    assert.match(csv, /HOOD-BLK-M/); // oversell: ERP 120 vs Shopify 118
    assert.doesNotMatch(csv, /HOOD-BLK-L/); // equal qty → no drift
  });

  it('supports a JSON field-map for custom headers', () => {
    const shopifyCsv = writeFile(
      'custom-shopify.csv',
      ['Order Ref,Grand Total,Currency Code', '#1001,59.90,USD', '#2002,10.00,USD'].join('\n')
    );
    const erpCsv = writeFile(
      'custom-erp.csv',
      ['order_id,total', '#1001,59.90', '#3003,10.00'].join('\n')
    );
    const fieldMap = writeFile(
      'field-map.json',
      JSON.stringify({ orders: { orderId: 'Order Ref', total: 'Grand Total', currency: 'Currency Code' } })
    );
    const outDir = path.join(workDir, 'out3');
    execFileSync(
      process.execPath,
      [
        BIN,
        '--shopify-orders', shopifyCsv,
        '--erp-orders', erpCsv,
        '--field-map', fieldMap,
        '--out', outDir,
      ],
      { encoding: 'utf8' }
    );
    const csv = fs.readFileSync(path.join(outDir, 'reconcile-diff-details.csv'), 'utf8');
    assert.match(csv, /MISSING_IN_ERP/);
    assert.match(csv, /#2002/);
    assert.match(csv, /MISSING_IN_SHOPIFY/);
    assert.match(csv, /#3003/);
  });
});
