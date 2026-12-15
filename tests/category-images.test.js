// A picture on the category, on both screens: the craftsman's app and the shop's
// own services screen use the same six files, and a category that matches none
// of them stays a plain row instead of getting the wrong garment.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const imgDir = path.join(ROOT, 'renderer', 'apps', 'img');
const files = ['cat-suit.jpg', 'cat-shirt.jpg', 'cat-trousers.jpg', 'cat-jacket.jpg', 'cat-galabeya.jpg', 'cat-tshirt.jpg'];
for (const f of files) {
  const p = path.join(imgDir, f);
  assert.ok(fs.existsSync(p), 'missing picture ' + f);
  assert.ok(fs.statSync(p).size > 2000, 'picture ' + f + ' looks empty');
  assert.ok(fs.statSync(p).size < 40000, 'picture ' + f + ' is too heavy for a phone');
}

const worker = fs.readFileSync(path.join(ROOT, 'renderer', 'apps', 'worker.html'), 'utf8');
assert.ok(/function catImg/.test(worker), 'the craftsman app has no picture mapping');
assert.ok(/<img src="img\/\$\{img\}"/.test(worker), 'the craftsman category chip carries no picture');

const services = fs.readFileSync(path.join(ROOT, 'renderer', 'services.html'), 'utf8');
assert.ok(/function catImg/.test(services), 'the shop services screen has no picture mapping');
assert.ok(/apps\/img\/\$\{catImg\(c\.name\)\}/.test(services), 'the shop category row carries no picture');
assert.ok(/\.cat-thumb\s*\{/.test(services), 'the shop thumbnail has no size');

// both sides match the same words to the same files
const reOf = (src) => (src.match(/\[\/بدل[^\]]*\]/g) || [])[0];
assert.strictEqual(reOf(worker), reOf(services), 'the two screens map categories differently');

console.log('category images ok: the same six pictures on both screens, matched by the same words');
