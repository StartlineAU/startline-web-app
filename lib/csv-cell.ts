const RAW_FORMULA_START = /^[=+\-@\t\r]/;
const FORMULA_START = /^[=+\-@]/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
const LEADING_WS = /^[\t\n\r\f\v \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/;

export function escapeCsvCell(value: string): string {
  let cell = value;
  const substantive = cell.replace(LEADING_WS, "");
  const formula = RAW_FORMULA_START.test(cell) || FORMULA_START.test(substantive);
  if (formula && !PLAIN_NUMBER.test(substantive)) cell = `'${cell}`;
  if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}
