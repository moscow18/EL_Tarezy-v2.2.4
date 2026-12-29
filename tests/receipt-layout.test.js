// The printed slip has to look like the shop's own invoice and print once.
//
// 1. buildReceiptHTML is rendered for real, in the real page, so the proof is
//    the HTML the printer would get, not a copy of it.
// 2. The page is cut to the receipt's own height, so the roll feeds one short
//    slip instead of a long strip. Proof: printToPDF at that height gives
//    exactly one page, and the text appears once.
// 3. The QR is big (38mm) and is the last thing on the slip.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { execSync } = require('child_process');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => {});

// A real QR, the same shape the app prints, so the proof shows the real thing.
const PNG = require('qrcode').toDataURL('http://192.168.1.9:3737/worker.html?scan=demo-token', { margin: 1, width: 420 });

function sh(cmd) { try { return execSync(cmd, { encoding: 'utf8' }); } catch (e) { return ''; } }

app.whenReady().then(async () => {
  const QR = await PNG;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-layout-'));
  let failed = null;
  try {
    const win = new BrowserWindow({ show: false, width: 1200, height: 900 });
    await win.loadFile(path.join(ROOT, 'renderer', 'pos-invoice.html'));
    await new Promise(r => setTimeout(r, 1500));

    const dbg = win.webContents.debugger; dbg.attach('1.3');
    // Measure in screen media: the print sheet hides every body child except
    // #receiptPrint, so a measuring box there would come back zero-height.
    await dbg.sendCommand('Emulation.setEmulatedMedia', { media: 'screen' });

    const pageSide = function (png) {
      settings = Object.assign({}, settings, { company_name: 'الترزي', currency: 'جنيه',
        address: '٣ شارع الجمهورية - المنصورة', phone: '01000000001', wa_phone1: '01000000002',
        receipt_footer: 'شكراً لزيارتكم', show_tailor_name: 1 });
      var items = [
        { service_name: 'تقصير بنطلون', quantity: 1, sell_price: 120, total: 120 },
        { service_name: 'تفصيل قميص', quantity: 2, sell_price: 450, total: 900 }
      ];
      invoiceItems = items;
      currentInvoiceNumber = '1042';
      var html = buildReceiptHTML({ invoiceNumber: '1042', invoice_date: '2026-12-15', invoice_time: '14:32',
        customer_name: 'محمود سيد', customer_phone: '01000000903', tailor_name: 'عم صابر',
        subtotal: 1020, discount_amount: 20, net_total: 1000, amount_paid: 1000, remaining: 0,
        items: items, qrDataUrl: png });
      document.getElementById('receiptPrint').innerHTML = html;
      var mm = measureReceiptMM(html);
      // #receiptPrint is display:none until print, so measure a laid-out probe.
      var probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:-10000px;top:0;width:66mm;direction:rtl;font-family:Cairo,Arial,sans-serif;';
      probe.innerHTML = html;
      document.body.appendChild(probe);
      var box = probe.querySelector('.receipt');
      var imgs = box.querySelectorAll('img');
      var qr = imgs[imgs.length - 1];
      var last = box.lastElementChild;
      var q = qr ? qr.getBoundingClientRect() : null;
      var qrLast = !!(last && last.contains(qr));
      probe.remove();
      return JSON.stringify({
        mm: Math.round(mm * 10) / 10,
        qrLast: qrLast,
        qrMM: q ? Math.round(q.width / 3.7795 * 10) / 10 : -1,
        has: ['رقم الفاتورة', 'التاريخ', 'الوقت', 'العميل', 'تليفون', 'الخياط', 'الصنف', 'الكمية', 'السعر',
              'الإجمالي', 'الخصم', 'الصافي', 'المدفوع', 'المتبقي', 'EL-Tarzy', 'محل الترزي', '01000000002']
             .filter(function (t) { return html.indexOf(t) === -1; })
      });
    };
    const res = JSON.parse(await win.webContents.executeJavaScript(
      'try{' + '(' + pageSide.toString() + ')(' + JSON.stringify(QR) + ')}catch(e){JSON.stringify({error:e.message})}'));


    assert.ok(!res.error, 'page threw: ' + res.error);
    assert.deepStrictEqual(res.has, [], 'missing on the slip: ' + res.has.join(', '));
    assert.ok(res.qrLast, 'the QR is not the last thing on the slip');
    assert.ok(res.qrMM >= 36, 'the QR is only ' + res.qrMM + 'mm wide, it has to be big');
    assert.ok(res.mm < 200, 'the slip measured ' + res.mm + 'mm, that is a long strip');

    // One page, cut to the slip's height.
    await dbg.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
    const pdf = "/tmp/slip.pdf";
    const data = await win.webContents.printToPDF({
      printBackground: true, margins: { marginType: 'none' },
      pageSize: { width: 3.1496, height: Math.max(2, res.mm / 25.4) }
    });
    fs.writeFileSync(pdf, data);
    const info = sh('pdfinfo "' + pdf + '"');
    const pages = (info.match(/Pages:\s+(\d+)/) || [])[1];
    assert.strictEqual(pages, '1', 'the slip printed on ' + pages + ' pages');

    const text = sh('pdftotext -layout "' + pdf + '" -');
    const copies = (text.match(/رقم الفاتورة/g) || []).length;
    assert.strictEqual(copies, 1, 'the invoice number line appears ' + copies + ' times');
    assert.ok(text.includes('1042') && text.includes('محمود'), 'the printed text is missing the invoice or the customer');

    console.log('receipt-layout ok: ' + res.mm + 'mm tall, ' + pages + ' page, QR ' + res.qrMM + 'mm and last');
  } catch (e) { failed = e; }
  if (failed) { console.error('FAIL receipt-layout: ' + failed.message); process.exitCode = 1; }
  app.quit();
});
