# shopify-erp-reconcile-cli

**English** | [中文说明](#中文说明)

Offline reconciliation CLI for Shopify stores: diff your **Shopify order/inventory exports** against your **ERP exports**, entirely on your own machine. Detects missed orders, duplicate ERP documents, amount/currency mismatches, and inventory drift — graded P1–P4 with concrete handling recommendations.

- **100% local**: no network calls, no uploads, no telemetry. Your data never leaves the machine.
- **Zero npm dependencies**: pure Node.js built-ins only.
- **Node.js >= 20**.

## Quick start

The package is **not published to the npm registry yet** — run it from a git checkout (zero install, zero dependencies):

```bash
git clone https://github.com/samlina-iit/shopify-erp-reconcile-cli.git
cd shopify-erp-reconcile-cli
node bin/shopify-erp-reconcile.js \
  --shopify-orders shopify-orders.csv \
  --erp-orders erp-orders.csv \
  --out ./reconcile-output
```

> 尚未发布到 npm registry，暂勿使用 `npx shopify-erp-reconcile-cli` 或 `npm install -g shopify-erp-reconcile-cli`（都会失败）；请先用上面的 git clone 方式运行。

Outputs in the chosen directory (default `./reconcile-output-<timestamp>/`):

- `reconcile-diff-details.csv` — every discrepancy with severity, both-side values, delta, and bilingual suggested actions.
- `reconcile-diff-report.md` — Chinese report grouping discrepancies by P1–P4 severity with per-type handling SOPs.

## Input CSV requirements

**Orders (both files):** a row per order; order number and total amount columns are required. Chinese and English Shopify/ERP export headers are auto-matched (e.g. `Name`/`订单号`, `Total`/`订单金额`, `Currency`/`币种`, `Financial Status`/`订单状态`, `Created at`/`下单时间`, `Cancelled at`). Use `--field-map` to map custom headers explicitly:

```json
{ "orders": { "orderId": "Order Ref", "total": "Grand Total", "currency": "Currency Code" } }
```

**Inventory (optional, both files):** SKU or inventory item id plus available quantity (e.g. `SKU`/`On hand`, `库存项目ID`/`可用库存`). SKU-only exports are paired automatically via the other side's unique SKU→ID mapping.

**Desensitize before reconciling:** delete PII columns first — buyer name, phone, detailed address, email, ID numbers, payment account identifiers. Keep only order number, SKU, quantity, amount, currency, status, and timestamps; those are all reconciliation needs.

## Severity grading (P1–P4)

| Grade | Meaning | Rules |
| --- | --- | --- |
| **P1 · critical** | Fix immediately | Missed order in ERP; amount mismatch caused by currency mismatch, Shopify-cancelled-but-ERP-active, or absolute delta ≥ 100; oversell-risk inventory drift with abs(delta) ≥ 10 |
| **P2 · high** | Fix the same day | Plain amount mismatch; oversell-risk drift with abs(delta) < 10; extra ERP document (missing in Shopify) |
| **P3 · medium** | Cycle-count this week | Phantom stock (ERP lower than Shopify) |
| **P4 · low** | Reserved | Within-tolerance diffs are filtered out and never produce rows |

## CLI reference

```
--shopify-orders <csv>       Shopify order export (desensitized)
--erp-orders <csv>           ERP order export
--shopify-inventory <csv>    Shopify inventory export (optional)
--erp-inventory <csv>        ERP inventory export (optional)
--field-map <json>           Explicit column mapping (see above)
--out <dir>                  Output directory
--amount-tolerance <n>       Amount tolerance (default 0.01)
--qty-tolerance <n>          Quantity tolerance (default 0)
--help                       Usage
```

## CI example (GitHub Actions)

Add this to your own repo's workflow. The package is not on npm yet, so the workflow checks out the repository and runs the bin script directly:

```yaml
name: reconcile
on: [workflow_dispatch]
jobs:
  reconcile:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run reconciliation
        run: |
          git clone https://github.com/samlina-iit/shopify-erp-reconcile-cli.git
          node shopify-erp-reconcile-cli/bin/shopify-erp-reconcile.js \
            --shopify-orders shopify-orders.csv --erp-orders erp-orders.csv --out ./out
      - uses: actions/upload-artifact@v4
        with:
          name: reconcile-report
          path: ./out
```

## Online tools & custom development

- Free online self-check (live, runs 100% in browser): <https://rockengineai.com/tools/reconcile>
- 中文在线自检（已上线，纯浏览器本地运行）：<https://rockengineai.com/zh/tools/reconcile>
- Custom development consulting: <https://rockengineai.com/custom-dev> · 定制开发咨询：<https://rockengineai.com/zh/custom-dev>

## License

MIT © RockEngine AI

---

# 中文说明

Shopify 独立站 × ERP **离线对账 CLI**：在本机比对 Shopify 订单/库存导出与 ERP 导出，100% 本地运行、不上传、不联网、零 npm 依赖（仅需 Node.js >= 20）。输出差异明细 CSV + 中文差异分级与处理建议 Markdown 报告（P1–P4）。

## 快速开始

**尚未发布到 npm registry**，请通过 git clone 直接运行（零安装、零依赖）：

```bash
git clone https://github.com/samlina-iit/shopify-erp-reconcile-cli.git
cd shopify-erp-reconcile-cli
node bin/shopify-erp-reconcile.js \
  --shopify-orders shopify订单.csv \
  --erp-orders erp订单.csv \
  --out ./reconcile-output

# 库存对账（可选，与订单对账可同时进行）
node bin/shopify-erp-reconcile.js \
  --shopify-inventory shopify库存.csv \
  --erp-inventory erp库存.csv
```

> 注意：`npx shopify-erp-reconcile-cli`、`npm install -g` 暂不可用（包未发布到 npm registry），请先使用上面的 git clone 方式。

输出（默认 `./reconcile-output-<时间戳>/`）：`reconcile-diff-details.csv`（差异明细，含严重度、双边数值、差异值与双语建议动作）与 `reconcile-diff-report.md`（按 P1–P4 分组的中文分级报告与各类差异处理 SOP）。

## 输入 CSV 列要求与脱敏提醒

- **订单（两侧）**：每行一个订单，**订单号、金额列为必需**。内置中英文表头别名自动匹配（`Name`/`订单号`、`Total`/`订单金额`、`Currency`/`币种`、`Financial Status`/`订单状态`、`Created at`/`下单时间`、`Cancelled at` 等）；自定义表头用 `--field-map` 显式指定。
- **库存（两侧，可选）**：SKU 或库存项目ID + 可用库存列；仅带 SKU 的导出会经另一侧唯一 SKU→ID 映射自动配对。
- **脱敏提醒**：导出后请**先整列删除**买家姓名、电话、详细地址、邮箱、证件号、支付账户标识等个人信息，只保留订单号、SKU、数量、金额、币种、状态、时间等对账必需字段。

## 严重度分级（P1–P4）

- **P1 · critical（立即处理）**：漏单；金额不一致（币种不一致 / Shopify 已取消但 ERP 仍有效 / |差额| ≥ 100）；超卖风险且 |差异数量| ≥ 10。
- **P2 · high（当日处理）**：金额不一致（普通差额）；超卖风险且 |差异数量| < 10；多单。
- **P3 · medium（本周盘点同步）**：幽灵库存（ERP 偏少）。
- **P4 · low（保留级）**：容差内差异已被过滤，不产生条目。

## 在线工具与定制开发

- 中文在线自检（已上线，纯浏览器本地运行）：<https://rockengineai.com/zh/tools/reconcile>
- Free online self-check (live, runs 100% in browser): <https://rockengineai.com/tools/reconcile>
- 定制开发咨询：<https://rockengineai.com/zh/custom-dev> · <https://rockengineai.com/custom-dev>

## 许可

MIT © RockEngine AI
