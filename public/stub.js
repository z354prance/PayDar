// Reads a pay stub PDF in the browser (the file never leaves the device) and pulls out
// pay date, gross pay, taxes withheld and deductions, current and year to date.
// Built and checked against Paycom earnings statements; other layouts use the same labels.
export async function readStubText(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const lines = [];
  for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
    const page = await doc.getPage(p), tc = await page.getTextContent();
    const rows = new Map();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push({ x: it.transform[4], s: it.str.trim() });
    }
    [...rows.entries()].sort((a, b) => b[0] - a[0]).forEach(([, r]) => lines.push(r.sort((a, b) => a.x - b.x).map(c => c.s).join('  ')));
  }
  return lines;
}
const num = s => Math.round(parseFloat(String(s).replace(/[$,]/g, '')) * 100);
const MONEY = /-?\$?\d[\d,]*\.\d\d/g;
// last two money amounts on a line are "current" and "year to date"
function pair(lines, re) {
  const l = lines.find(t => re.test(t)); if (!l) return null;
  const m = l.replace(re, ' ').match(MONEY); if (!m || !m.length) return null;
  return m.length >= 2 ? { cur: num(m[m.length - 2]), ytd: num(m[m.length - 1]) } : { cur: num(m[0]), ytd: num(m[0]) };
}
function date(lines, re) {
  for (const l of lines) { const m = re.exec(l); if (m) { const [mo, d, y] = m[1].split('/'); return `${y.length === 2 ? '20' + y : y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; } }
  return null;
}
export function parseStub(lines) {
  const payDate = date(lines, /Pay Date:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i), start = date(lines, /Period Start:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i), end = date(lines, /Period End:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);
  const f = {
    gross: pair(lines, /Gross Pay/i), net: pair(lines, /^\s*Net Pay(?! Distribution)/i),
    fed: pair(lines, /Federal\s+W\/?H|Federal Income Tax|Fed(eral)? Withholding/i),
    state: pair(lines, /([A-Z][a-z]+) State W\/?H|State Income Tax/),
    ss: pair(lines, /Social Security|OASDI/i), med: pair(lines, /Medicare/i),
    k401: pair(lines, /^\s*401\(?k\)?(?!.*Match)(?!.*Repay)(?!.*Loan)/i),
    medical: pair(lines, /^(?!.*(FSA|HSA|Flexible))(?=.*(Medical|Dental|Vision))/i), fsa: pair(lines, /FSA|HSA|Flexible Spending/i),
    ltd: pair(lines, /Long Term Disability/i), std: pair(lines, /Short Term Disability/i),
  };
  const st = lines.map(l => /([A-Z][a-z]+) State W\/?H/.exec(l)).find(Boolean);
  if (!f.gross || !payDate) throw new Error('Couldn’t find the pay date and gross pay on this stub.');
  const g = k => f[k] || { cur: 0, ytd: 0 };
  // Medical and FSA come out before every tax; the 401(k) before income tax only
  const pretaxAll = { cur: g('medical').cur + g('fsa').cur, ytd: g('medical').ytd + g('fsa').ytd };
  return { payDate, start, end, state: st ? st[1] : null, gross: g('gross'), net: g('net'), fed: g('fed'), stateWh: g('state'), ss: g('ss'), med: g('med'),
    k401: g('k401'), pretax: pretaxAll, posttax: { cur: g('ltd').cur + g('std').cur, ytd: g('ltd').ytd + g('std').ytd },
    taxable: { cur: g('gross').cur - g('k401').cur - pretaxAll.cur, ytd: g('gross').ytd - g('k401').ytd - pretaxAll.ytd } };
}
