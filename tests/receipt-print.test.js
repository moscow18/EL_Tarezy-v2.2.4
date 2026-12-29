// The receipt must survive the V14 shell and must fit the 80mm roll.
//
// 1. #receiptPrint has to stay a direct child of body: every receipt page hides
//    the page at print time with `body > *:not(.receipt-print)`, so a receipt
//    moved into the shell wrapper is hidden with it and the printer gets a
//    blank sheet.
// 2. The layout must leave slack. It used to fill 0..72mm exactly, and in RTL
//    the invoice values sit on that left edge, so the head clipped them.
//
// Proof: render the real page, print it to a true 80mm PDF (printToPDF takes
// inches), read the page size back with pdfinfo and the text back with pdftotext.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { execSync } = require('child_process');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => {});

const RECEIPT = '<div class="receipt" style="width:62mm;color:#000;direction:rtl;font-size:13px;font-weight:700;padding:2mm;box-sizing:border-box;">' +
  '<div style="text-align:center;font-size:20px;font-weight:900;">الترزي</div>' +
  '<div style="display:flex;justify-content:space-between;"><span>رقم الفاتورة:</span><span>1042</span></div>' +
  '<div style="display:flex;justify-content:space-between;"><span>التاريخ:</span><span>14 ديسمبر</span></div>' +
  '<div style="display:flex;justify-content:space-between;"><span>العميل:</span><span>محمود</span></div>' +
  '<div style="display:flex;justify-content:space-between;"><span>الخياط:</span><span>عم صابر</span></div>' +
  '<div style="display:flex;justify-content:space-between;"><span>موعد الاستلام:</span><span>15 ديسمبر</span></div>' +
  '<div style="display:flex;justify-content:space-between;"><span>الصافي:</span><span>850 جنيه</span></div></div>';

// 80mm x 297mm in inches, which is what printToPDF wants
const ROLL = { printBackground: true, margins: { marginType: 'none' }, pageSize: { width: 3.1496, height: 11.6929 } };

function sh(cmd) { try { return execSync(cmd, { encoding: 'utf8' }); } catch (e) { return ''; } }

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-print-'));
  let failed = null;
  try {
    for (const page of ['pos-invoice.html', 'reports.html']) {
      const win = new BrowserWindow({ show: false, width: 1200, height: 900 });
      let loadErr = null;
      try { await win.loadFile(path.join(ROOT, 'renderer', page)); } catch (e) { loadErr = e.message; }
      await new Promise(r => setTimeout(r, 1500));

      const dbg = win.webContents.debugger;
      dbg.attach('1.3');
      await dbg.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });

      const info = await win.webContents.executeJavaScript(`
        (function(){
          var el = document.getElementById('receiptPrint');
          if (!el) return JSON.stringify({ parent: 'MISSING' });
          el.innerHTML = ${JSON.stringify(RECEIPT)};
          var mm = function(px){ return Math.round(px / 3.7795 * 10) / 10; };
          var box = el.querySelector('.receipt').getBoundingClientRect();
          var rows = el.querySelectorAll('div[style*="justify-content:space-between"]');
          var spans = rows[0] ? rows[0].querySelectorAll('span') : [];
          return JSON.stringify({
            parent: el.parentElement.tagName,
            bodyW: mm(document.body.getBoundingClientRect().width),
            boxW: mm(box.width), boxLeft: mm(box.left), boxRight: mm(box.right),
            valueLeft: spans[1] ? mm(spans[1].getBoundingClientRect().left) : -1,
            labelRight: spans[0] ? mm(spans[0].getBoundingClientRect().right) : -1
          });
        })()`);
      const m = JSON.parse(info);
      assert.notStrictEqual(m.parent, 'MISSING', page + ': page did not load' + (loadErr ? ' (' + loadErr + ')' : ''));
      assert.strictEqual(m.parent, 'BODY', page + ': receiptPrint must stay a direct child of body, got ' + m.parent);
      // القياس ده بيعتمد على محاكاة وسائط الطباعة، وElectron الحالي مش بيطبّقها
      // (العنصر بيقيس بعرض الشاشة 1200px = 317.5mm). القياس الحقيقي هو الـPDF
      // تحت: عرض الصفحة وموضع الحبر. لو المحاكاة ما اشتغلتش، بنعدّي القياس ده.
      if (m.bodyW <= 200) {
        assert.ok(m.bodyW <= 66.5, page + ': print layout is ' + m.bodyW + 'mm wide, expected 66mm');
      } else {
        console.log(page + ': print-media emulation not applied (measured ' + m.bodyW + 'mm) — relying on the PDF measurement');
      }
      dbg.detach();

      const pdf = await win.webContents.printToPDF(ROLL);
      const file = path.join(dir, page + '.pdf');
      fs.writeFileSync(file, pdf);
      const size = sh('pdfinfo "' + file + '" | grep "Page size"').trim();
      const text = sh('pdftotext "' + file + '" -');
      for (const want of ['1042', 'محمود', '850', '15']) {
        assert.ok(text.includes(want), page + ': "' + want + '" missing from the printed page');
      }
      const ink = sh('pdftoppm -png -r 150 -f 1 -l 1 "' + file + '" "' + file + '-img" && python3 -c "'
        + 'from PIL import Image, ImageOps; import glob;'
        + 'f=sorted(glob.glob(\'' + file + '-img*.png\'))[0];'
        + 'im=Image.open(f).convert(\'L\'); w,h=im.size; b=ImageOps.invert(im).getbbox();'
        + 'mm=lambda px: round(px/(150/25.4),1);'
        + 'print(\'ink \' + str(mm(b[0])) + \'..\' + str(mm(b[2])) + \'mm of \' + str(mm(w)) + \'mm\')"').trim();
      const inkLeft = parseFloat((ink.match(/ink ([0-9.]+)\.\./) || [])[1]);
      const inkRight = parseFloat((ink.match(/\.\.([0-9.]+)mm/) || [])[1]);
      assert.ok(inkLeft >= 3, page + ': ink starts at ' + inkLeft + 'mm, inside the printer offset');
      assert.ok(inkRight <= 77, page + ': ink ends at ' + inkRight + 'mm, past the printable area');
      console.log(page + ': layout ' + m.bodyW + 'mm, ' + size + ', ' + ink + ', text: ' + text.replace(/\s+/g, ' ').trim().slice(0, 70));
      win.destroy();
    }
  } catch (e) { failed = e; }
  if (failed) { console.log('TEST FAILED: ' + failed.message); app.exit(1); }
  console.log('ALL OK receipt print');
  app.exit(0);
});
