// The receipt must survive the V14 shell. The shell moves every page element
// into #v14-content, and every receipt page hides the page at print time with
// `body > *:not(.receipt-print)`. If the receipt gets moved too, it is hidden
// with its wrapper and the printer receives an empty page.
// Proof: render the real page, print it to PDF at A4 and at 80mm, and read the
// text back out of the PDF.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { execSync } = require('child_process');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => { /* keep going: the next page opens its own window */ });
const RECEIPT = '<div class="receipt" style="width:68mm;color:#000;direction:rtl;font-size:13px;font-weight:700;padding:2mm;">' +
  '<div style="text-align:center;font-size:20px;font-weight:900;">الترزي</div>' +
  '<div>فاتورة رقم: 1042</div><div>العميل: محمود</div><div>الخيال: عم صابر</div>' +
  '<div>الإجمالي: 850 جنيه</div><div>موعد الاستلام: 15 ديسمبر</div></div>';

function textOf(pdfPath) {
  try { return execSync('pdftotext "' + pdfPath + '" -', { encoding: 'utf8' }); } catch (e) { return ''; }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-print-'));
  let failed = null;
  try {
    for (const page of ['pos-invoice.html', 'reports.html']) {
      const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
      let loadErr = null;
      try { await win.loadFile(path.join(ROOT, 'renderer', page)); }
      catch (e) { loadErr = e.message; }
      await new Promise(r => setTimeout(r, 1800));

      // the receipt is a direct child of body, and the shell left it there
      const parent = await win.webContents.executeJavaScript(
        '(function(){var el=document.getElementById("receiptPrint");return el&&el.parentElement?el.parentElement.tagName:"MISSING";})()');
      assert.notStrictEqual(parent, 'MISSING', page + ': page did not load' + (loadErr ? ' (' + loadErr + ')' : ''));
      assert.strictEqual(parent, 'BODY', page + ': receiptPrint must stay a direct child of body, got ' + parent);

      await win.webContents.executeJavaScript(
        'document.getElementById("receiptPrint").innerHTML = ' + JSON.stringify(RECEIPT) + '; "ok"');
      await new Promise(r => setTimeout(r, 300));

      for (const [label, opts] of [
        ['a4', { printBackground: true, pageSize: 'A4' }],
        ['80mm', { printBackground: true, margins: { marginType: 'none' }, pageSize: { width: 80000, height: 200000 } }]
      ]) {
        const pdf = await win.webContents.printToPDF(opts);
        const file = path.join(dir, page + '-' + label + '.pdf');
        fs.writeFileSync(file, pdf);
        const text = textOf(file);
        assert.ok(text.includes('1042'), page + ' ' + label + ': invoice number missing from the printed page');
        assert.ok(text.includes('850'), page + ' ' + label + ': total missing from the printed page');
        console.log(page + ' ' + label + ' -> ' + pdf.length + ' bytes, text: ' + text.replace(/\s+/g, ' ').trim().slice(0, 90));
      }
      win.destroy();
    }
  } catch (e) { failed = e; }
  if (failed) { console.log('TEST FAILED: ' + failed.message); app.exit(1); }
  console.log('ALL OK receipt print');
  app.exit(0);
})();
