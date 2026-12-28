import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseCsvText, csvEscape } from '../src/csv.js';

describe('parseCsvText', () => {
  it('parses a simple header + rows', () => {
    const rows = parseCsvText('order_id,total\n#1001,59.90\n#1002,128.00\n');
    assert.deepEqual(rows, [
      ['order_id', 'total'],
      ['#1001', '59.90'],
      ['#1002', '128.00'],
    ]);
  });

  it('handles quoted fields with commas and escaped quotes', () => {
    const rows = parseCsvText('sku,note\nHOOD-BLK-M,"color, black, ""M"" size"');
    assert.deepEqual(rows, [
      ['sku', 'note'],
      ['HOOD-BLK-M', 'color, black, "M" size'],
    ]);
  });

  it('handles CRLF line endings and a UTF-8 BOM', () => {
    const rows = parseCsvText('﻿订单号,金额\r\n#1001,59.90\r\n#1002,128.00\r\n');
    assert.deepEqual(rows, [
      ['订单号', '金额'],
      ['#1001', '59.90'],
      ['#1002', '128.00'],
    ]);
  });

  it('skips blank lines but keeps meaningful single-column rows', () => {
    const rows = parseCsvText('a,b\n\n1,2\n\n');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('returns an empty array for empty input', () => {
    assert.deepEqual(parseCsvText(''), []);
    assert.deepEqual(parseCsvText(null), []);
  });

  it('handles a trailing row without a final newline', () => {
    const rows = parseCsvText('a,b\n1,2');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('csvEscape', () => {
  it('quotes values containing commas, quotes, or newlines', () => {
    assert.equal(csvEscape('plain'), 'plain');
    assert.equal(csvEscape('a,b'), '"a,b"');
    assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
    assert.equal(csvEscape('line1\nline2'), '"line1\nline2"');
  });

  it('renders null and undefined as empty strings', () => {
    assert.equal(csvEscape(null), '');
    assert.equal(csvEscape(undefined), '');
  });
});
