/**
 * Chinese Markdown report: severity grouping (P1–P4) + per-type handling SOP.
 */

import { SEVERITY_ORDER, SEVERITY_LABELS, TYPE_LABELS_ZH } from './grading.js';

export const SOP_BY_TYPE = {
  MISSING_IN_ERP: [
    '在 Shopify 后台核实订单状态（已付款/已发货），确认订单真实有效。',
    '在 ERP 中按订单号、金额、下单时间手工补录该订单（或触发 ERP 重新拉单）。',
    '补录后核对物流面单/发货信息，确保履约链路完整。',
    '回查 Shopify→ERP 同步通道（Webhook/接口任务）失败原因，避免再次漏单。',
  ],
  MISSING_IN_SHOPIFY: [
    '在 ERP 中核实该单据来源：是否为手工单、线下单或重复导入。',
    '确认为重复/无效单据后，在 ERP 中作废或删除；若为有效线下单，评估是否需要补录到 Shopify。',
    '检查 ERP 自动审单/建单规则，避免生成无来源的空单。',
  ],
  AMOUNT_MISMATCH: [
    '双边同时打开该订单明细，逐项核对商品金额、运费、税费、折扣。',
    '确认是否存在退款、部分退款、折扣码未同步或汇率折算差异。',
    '若 Shopify 已取消但 ERP 仍有效：先在 ERP 作废/红冲，再检查取消同步链路。',
    '修正 ERP 金额后重新导出对账，确认差异清零。',
  ],
  INVENTORY_DRIFT: [
    '先按 ERP 可用库存冻结/调低该 SKU 的可售数量，防止超卖继续发生（超卖风险场景）。',
    '对实物进行盘点，确认真实在库数量。',
    '以盘点结果为准，在数量偏少的一侧做库存校准（ERP 校准或 Shopify 校准）。',
    '回查近期手动改库、取消单未回补、多仓映射错误等常见成因。',
  ],
};

/** Render the graded diff rows + counters into a Chinese Markdown report. */
export function renderMarkdownReport({ rows, counters, warnings, inputs, options, now = new Date() }) {
  const stamp = now.toISOString().replace('T', ' ').slice(0, 19);
  const byType = {};
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const row of rows) {
    byType[row.type] = (byType[row.type] || 0) + 1;
    bySeverity[row.severity] = (bySeverity[row.severity] || 0) + 1;
  }

  const lines = [];
  lines.push('# Shopify × ERP 对账差异分级与处理建议报告');
  lines.push('');
  lines.push(`- 生成时间（UTC）：${stamp}`);
  lines.push(`- 输入文件：${inputs.join('；')}`);
  lines.push(
    `- 容差设置：金额容差 ${options.amountTolerance}；库存数量容差 ${options.qtyTolerance}`
  );
  lines.push(`- 对账范围：${counters.orders ? '订单对账' : ''}${counters.orders && counters.inventory ? ' + ' : ''}${counters.inventory ? '库存对账' : ''}`);
  lines.push('');
  lines.push('> 输入 CSV 已脱敏：不含买家姓名、电话、详细地址、邮箱等个人信息（PII）。本工具 100% 本地运行，数据不出本机。');
  lines.push('');
  lines.push('## 一、总览统计');
  lines.push('');
  lines.push('| 差异类型 | 条数 |');
  lines.push('| --- | --- |');
  for (const type of ['MISSING_IN_ERP', 'MISSING_IN_SHOPIFY', 'AMOUNT_MISMATCH', 'INVENTORY_DRIFT']) {
    if (byType[type]) lines.push(`| ${TYPE_LABELS_ZH[type]} | ${byType[type]} |`);
  }
  if (rows.length === 0) lines.push('| （无差异） | 0 |');
  lines.push('');
  lines.push('| 严重度 | 条数 |');
  lines.push('| --- | --- |');
  for (const sev of SEVERITY_ORDER) {
    lines.push(`| ${SEVERITY_LABELS[sev]} | ${bySeverity[sev] || 0} |`);
  }
  lines.push('');
  if (counters.orders) {
    lines.push(
      `订单对账：Shopify 订单 ${counters.orders.shopifyOrders} 条，ERP 单据 ${counters.orders.erpOrders} 条（取消且 ERP 无需处理 ${counters.orders.cancelledSkipped} 条，金额缺失无法核对 ${counters.orders.unverifiable} 条）。`
    );
    lines.push('');
  }
  if (counters.inventory) {
    lines.push(
      `库存对账：Shopify 库存行 ${counters.inventory.inventoryItemsChecked} 条，无法核对 ${counters.inventory.inventoryUnverifiable} 条，ERP 侧无 Shopify 数据的行 ${counters.inventory.inventoryErpRowsWithoutShopifyData} 条。`
    );
    lines.push('');
  }

  lines.push('## 二、严重度分级规则');
  lines.push('');
  lines.push('- **P1 · critical**：漏单；金额不一致（币种不一致 / Shopify 已取消但 ERP 仍有效）；金额差额 ≥ 100；库存超卖风险且 |差异数量| ≥ 10。');
  lines.push('- **P2 · high**：金额不一致（普通金额差额）；库存超卖风险且 |差异数量| < 10；多单。');
  lines.push('- **P3 · medium**：幽灵库存（ERP 库存偏少，盘点后同步）。');
  lines.push('- **P4 · low**：保留级——容差内差异已被过滤，不产生条目。');
  lines.push('');

  lines.push('## 三、按严重度分组的差异明细');
  lines.push('');
  for (const sev of SEVERITY_ORDER) {
    const group = rows.filter((r) => r.severity === sev);
    if (group.length === 0) continue;
    lines.push(`### ${SEVERITY_LABELS[sev]}（${group.length} 条）`);
    lines.push('');
    for (const row of group) {
      lines.push(
        `- 【${row.mode}·${TYPE_LABELS_ZH[row.type]}】${row.object}：Shopify=${row.shopifyValue || '—'}，ERP=${row.erpValue || '—'}，差异=${row.delta || '—'}${row.reason ? `（${row.reason}）` : ''}`
      );
      if (row.actionZh) lines.push(`  - 建议：${row.actionZh}`);
    }
    lines.push('');
  }
  if (rows.length === 0) {
    lines.push('本次对账未发现超出容差的差异。');
    lines.push('');
  }

  lines.push('## 四、各类差异处理建议（SOP）');
  lines.push('');
  for (const type of ['MISSING_IN_ERP', 'MISSING_IN_SHOPIFY', 'AMOUNT_MISMATCH', 'INVENTORY_DRIFT']) {
    if (!byType[type]) continue;
    lines.push(`### ${TYPE_LABELS_ZH[type]}`);
    lines.push('');
    SOP_BY_TYPE[type].forEach((step, i) => lines.push(`${i + 1}. ${step}`));
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push('## 五、数据质量警告');
    lines.push('');
    for (const w of warnings) lines.push(`- ${w}`);
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
