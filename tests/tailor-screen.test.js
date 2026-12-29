// The craftsman's invoice screen has to be the shop's own catalog, not a
// blank box he types item names into.
//
// The page is the real worker.html with the network stubbed, so what is checked
// is the markup a craftsman's phone renders: categories across the top, the
// items of the chosen category as rows, a tap adds the item, no prices.
const assert = require('assert');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => {});

const SERVICES = [
  { id: 1, name: 'تقصير بنطلون', category_name: 'بنطلون' },
  { id: 2, name: 'تضييق بنطلون', category_name: 'بنطلون' },
  { id: 3, name: 'تفصيل قميص', category_name: 'قميص' }
];

app.whenReady().then(async () => {
  let failed = null;
  try {
    const win = new BrowserWindow({ show: false, width: 420, height: 900 });
    await win.loadFile(path.join(ROOT, 'renderer', 'apps', 'worker.html'));
    await new Promise(r => setTimeout(r, 800));

    const pageSide = function (services) {
      window.fetch = function (u) {
        var url = String(u);
        var body = url.indexOf('customers') > -1 ? [{ id: 7, name: 'محمود سيد', phone: '01000000903' }]
          : url.indexOf('services') > -1 ? services
          : {};
        return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve(body); } });
      };
      T = 'test-token';
      return newInv().then(function () {
        return new Promise(function (done) { setTimeout(done, 250); });
      }).then(function () {
        var cats = [].map.call(document.querySelectorAll('#cats button'), function (b) { return b.textContent.trim(); });
        var rows = [].map.call(document.querySelectorAll('#svcs button'), function (b) { return b.textContent.replace('+', '').trim(); });
        var firstItem = document.querySelector('#svcs button');
        if (firstItem) firstItem.click();
        var picked = [].map.call(document.querySelectorAll('#its .row'), function (r) { return r.textContent.replace(/\s+/g, ' ').trim(); });
        var svcsText = document.getElementById('svcs').textContent;
        var typedBox = document.querySelector('#sn');
        return JSON.stringify({
          cats: cats, rows: rows, picked: picked,
          hasPrice: /جنيه|ج\.م|\d+\.\d\d/.test(svcsText),
          typedInput: !!typedBox,
          catsArePlain: !document.querySelector('#cats button span')
        });
      });
    };

    const res = JSON.parse(await win.webContents.executeJavaScript(
      '(' + pageSide.toString() + ')(' + JSON.stringify(SERVICES) + ')'));

    assert.deepStrictEqual(res.cats, ['بنطلون', 'قميص'], 'categories are not the shop\'s own: ' + JSON.stringify(res.cats));
    assert.deepStrictEqual(res.rows, ['تقصير بنطلون', 'تضييق بنطلون'], 'the first category does not list its items: ' + JSON.stringify(res.rows));
    assert.strictEqual(res.picked.length, 1, 'tapping an item did not add it');
    assert.ok(/تقصير بنطلون/.test(res.picked[0]) && /1/.test(res.picked[0]), 'the picked row is wrong: ' + res.picked[0]);
    assert.strictEqual(res.hasPrice, false, 'a price leaked onto the craftsman screen');
    assert.strictEqual(res.typedInput, false, 'the free-text item box is still the main way in');
    console.log('tailor-screen ok: ' + res.cats.join(' / ') + ' -> ' + res.rows.join('، '));
  } catch (e) { failed = e; }
  if (failed) { console.error('FAIL tailor-screen: ' + failed.message); process.exitCode = 1; }
  app.quit();
});
