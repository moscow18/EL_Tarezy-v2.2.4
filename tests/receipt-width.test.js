// The slip must never be drawn wider than the print head can reach.
// An 80mm roll prints about 72mm; drawing 78mm lost the right edge of every
// line on real paper, so the page width is now chosen by the app, not the driver.
const assert = require('assert');
const doc = require('../receipt-doc');

// the default for each roll
assert.strictEqual(doc.geometry(80, 0).pageW, 72, 'an 80mm roll must default to a 72mm page');
assert.strictEqual(doc.geometry(82, 0).pageW, 72, 'an 82mm roll must default to a 72mm page');
assert.strictEqual(doc.geometry(58, 0).pageW, 48, 'a 58mm roll must default to a 48mm page');
assert.strictEqual(doc.geometry(undefined, undefined).pageW, 72, 'a missing setting must fall back to the safe 80mm width');

// the shop can widen it, but never past the paper
assert.strictEqual(doc.geometry(80, 76).pageW, 76, 'an explicit width must be honoured');
assert.strictEqual(doc.geometry(80, 200).pageW, 79, 'a width wider than the roll must be clamped to the roll');
assert.strictEqual(doc.geometry(80, 10).pageW, 40, 'an absurdly narrow width must be lifted to something readable');

// content sits inside the page with 1mm of air each side
const g = doc.geometry(80, 0);
assert.strictEqual(g.contentW, g.pageW - 2, 'content width must leave 1mm each side');

// the document the printer receives carries that width, and an @page rule
const html = doc.document('<div class="receipt">x</div>', g.pageW, g.contentW, '/fonts');
assert.ok(html.includes(`width: ${g.pageW}mm`), 'the document does not use the chosen page width');
assert.ok(html.includes(`width: ${g.contentW}mm`), 'the document does not use the chosen content width');

// the ruler slip labels the same width it draws
const ruler = doc.rulerHTML(g.contentW, g.pageW);
assert.ok(ruler.includes(String(g.contentW)), 'the ruler does not state the printed width');
assert.ok(!ruler.includes(`${g.pageW + 5}mm`), 'the ruler marks a line past the page');

// the print path uses this module, not its own arithmetic
const fs = require('fs');
const path = require('path');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
assert.ok(/require\('\.\/receipt-doc'\)\.geometry\(payload\.paperWidthMM, payload\.printWidthMM\)/.test(main),
  'the print path does not take its geometry from receipt-doc');
assert.ok(/print:ruler/.test(main), 'there is no ruler print path');

// and every caller hands the stored width through
const pos = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'js', 'pos-invoice.js'), 'utf8');
assert.ok(/printWidthMM: printMM/.test(pos), 'the invoice print does not pass the print width');
const reports = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'js', 'reports.js'), 'utf8');
assert.ok(/printWidthMM: printW/.test(reports), 'the reports print does not pass the print width');

console.log('receipt-width ok: 80/82mm rolls draw at 72mm, 58mm at 48mm, and the print path reads it from receipt-doc');
