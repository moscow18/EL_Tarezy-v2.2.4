// The slip's page geometry, and the document the printer receives.
//
// Kept in its own module so the exact same numbers are used by the print path
// and by the checks that measure what came out. The rule the shop learned the
// hard way: an 80mm roll does not print 80mm. Its head prints about 72mm, so a
// page drawn wider than that loses its right edge (the labels, the totals, the
// QR) no matter what the Windows driver says it can do. The page is therefore
// drawn at the printer's safe width, not the paper's width.

// The widest a slip may be drawn for each roll, in millimetres.
const SAFE_WIDTH_MM = { 58: 48, 80: 72, 82: 72 };

function geometry(paperMM, printWidthMM) {
  const paper = [58, 80, 82].indexOf(parseInt(paperMM, 10)) >= 0 ? parseInt(paperMM, 10) : 80;
  const auto = SAFE_WIDTH_MM[paper];
  let pageW = parseInt(printWidthMM, 10);
  if (!(pageW > 0)) pageW = auto;
  // Never wider than the roll, never so narrow the slip stops reading.
  pageW = Math.min(paper - 1, Math.max(40, pageW));
  const contentW = pageW - 2;                       // 1mm of air each side
  const winW = Math.round((pageW / 25.4) * 96);
  return { paperMM: paper, pageW, contentW, winW, auto };
}

function document(html, pageW, contentW, fontDir) {
  const fonts = String(fontDir || '').replace(/\\/g, '/');
  return `<!DOCTYPE html>
<html lang="ar" dir="ltr">
<head>
  <meta charset="UTF-8" />
  <style>
    /* The slip's own type: Ruqaa for the shop's voice, IBM Plex Sans Arabic for
       everything a customer has to read at 80 mm, Plex Mono for figures. */
    @font-face { font-family: 'Aref Ruqaa'; font-style: normal; font-weight: 400; src: url('file:///${fonts}/identity/aref-ruqaa-400-arabic.woff2') format('woff2'); }
    @font-face { font-family: 'Aref Ruqaa'; font-style: normal; font-weight: 700; src: url('file:///${fonts}/identity/aref-ruqaa-700-arabic.woff2') format('woff2'); }
    @font-face { font-family: 'Aref Ruqaa'; font-style: normal; font-weight: 400; src: url('file:///${fonts}/identity/aref-ruqaa-400-latin.woff2') format('woff2'); }
    @font-face { font-family: 'Aref Ruqaa'; font-style: normal; font-weight: 700; src: url('file:///${fonts}/identity/aref-ruqaa-700-latin.woff2') format('woff2'); }
    @font-face { font-family: 'IBM Plex Sans Arabic'; font-style: normal; font-weight: 400; src: url('file:///${fonts}/plex/01.woff2') format('woff2'); }
    @font-face { font-family: 'IBM Plex Sans Arabic'; font-style: normal; font-weight: 500; src: url('file:///${fonts}/plex/05.woff2') format('woff2'); }
    @font-face { font-family: 'IBM Plex Sans Arabic'; font-style: normal; font-weight: 600; src: url('file:///${fonts}/plex/09.woff2') format('woff2'); }
    @font-face { font-family: 'Cairo'; font-style: normal; font-weight: 400; src: url('file:///${fonts}/Cairo-Regular.ttf') format('truetype'); }
    @font-face { font-family: 'Cairo'; font-style: normal; font-weight: 600; src: url('file:///${fonts}/Cairo-SemiBold.ttf') format('truetype'); }
    @font-face { font-family: 'Cairo'; font-style: normal; font-weight: 700; src: url('file:///${fonts}/Cairo-Bold.ttf') format('truetype'); }
    @font-face { font-family: 'Cairo'; font-style: normal; font-weight: 900; src: url('file:///${fonts}/Cairo-Black.ttf') format('truetype'); }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${pageW}mm;
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      direction: ltr;
      overflow: hidden;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    #receiptRoot {
      width: ${contentW}mm;
      margin: 0 auto;
      padding: 1.5mm 1mm 2.5mm 1mm;
      direction: rtl;
      font-family: 'IBM Plex Sans Arabic', 'Tahoma', Arial, sans-serif;
      color: #000000;
    }
    #receiptRoot .receipt {
      width: 100% !important;
      max-width: 100% !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    img { max-width: 100%; }
  </style>
</head>
<body>
  <div id="receiptRoot">${html}</div>
</body>
</html>`;
}

// A ruler slip: numbered marks every 5mm across the paper, so the shop can see
// on real paper exactly where the print head stops and set the width to match.
function rulerHTML(contentW, pageW) {
  const marks = [];
  for (let mm = 5; mm < contentW; mm += 5) {
    marks.push(`<div style="display:flex;align-items:center;gap:1mm;font-size:9px;font-weight:700;line-height:1.15;">
      <span style="width:6mm;text-align:left;">${mm}</span>
      <span style="flex:1;border-bottom:1px solid #000;height:1px;"></span>
    </div>`);
  }
  return `<div class="receipt" style="width:100%;direction:rtl;font-family:'Cairo','Tahoma',Arial,sans-serif;color:#000;">
    <div style="text-align:center;font-weight:900;font-size:14px;margin-bottom:1mm;">اختبار عرض الطباعة</div>
    <div style="text-align:center;font-size:10px;font-weight:700;margin-bottom:2mm;">العرض المطبوع ${contentW} مم من ${pageW} مم</div>
    ${marks.join('')}
    <div style="text-align:center;font-size:10px;font-weight:700;margin-top:2mm;line-height:1.35;">
      لو الرقم الأخير مقطوع أو مش باين،<br>قلّل العرض من بيانات المحل بمقدار ٢ مم وجرب تاني.
    </div>
    <div style="text-align:center;font-size:9px;font-weight:700;margin-top:2mm;">|← يمين الورقة &nbsp;&nbsp;&nbsp; شمال الورقة →|</div>
  </div>`;
}

module.exports = { geometry, document, rulerHTML, SAFE_WIDTH_MM };
