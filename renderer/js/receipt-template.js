/* ============================================================
   The receipt slip template - one document, two callers.
   The till prints it (pos-invoice.js) and the settings page previews it,
   so what the shop sees in settings is literally what prints. The template
   takes its data through ctx instead of reaching for page globals.
   ============================================================ */
(function () {
  function build(inv, ctx) {
  const cur = ctx.settings.currency || 'جنيه';
  const items = inv.items || ctx.items || [];
  const totalQty = items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  const itemsRows = items.map((item, i) => `
    <tr>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 1px;font-weight:400;">${i + 1}</td>
      <td style="border-bottom:1px dotted #000;padding:2.5px 2px;font-weight:400;word-break:break-word;">${item.service_name}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:400;">${item.quantity}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:400;">${ctx.fmt(item.sell_price)}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:500;">${ctx.fmt(item.total)}</td>
    </tr>`).join('');

  const invNum = inv.invoiceNumber || inv.invoice_number || ctx.invoiceNumber;
  const rawDate = inv.invoice_date || inv.created_at || new Date().toISOString();
  const d = new Date(String(rawDate).length <= 10 ? rawDate + 'T' + (inv.invoice_time || '00:00') : rawDate);
  // his rule: dd/mm/yyyy and 24-hour times everywhere
  const ddmm = (x) => String(x.getDate()).padStart(2, '0') + '/' + String(x.getMonth() + 1).padStart(2, '0') + '/' + x.getFullYear();
  const hhmm = (x) => String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0') + ':' + String(x.getSeconds()).padStart(2, '0');
  const date = isNaN(d) ? String(rawDate) : ddmm(d);
  // the printed time is the invoice's own time; a date with no time source
  // must not print 00:00:00
  const createdTime = (String(inv.created_at || '').match(/\d{2}:\d{2}(:\d{2})?/) || [])[0];
  const time = inv.invoice_time || createdTime || '';
  const pickupAt = inv.pickup_at || ((typeof ctx.pickupAt === 'function' ? ctx.pickupAt() : null));

  // One field per line, label on the right and value on the left, in his order.
  const row = (label, value, strong) => `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:4px;margin-bottom:2.5px;"><span style="white-space:nowrap;font-weight:400;">${label}</span><span style="font-weight:${strong ? '600' : '500'};text-align:left;word-break:break-word;">${value}</span></div>`;

  // his rule: the slip carries the word EXPRESS in English and nothing else -
  // no percentage, no surcharge line, no Arabic, no box
  const expressLabel = Number(inv.express_percent || 0) > 0
    ? `<div style="text-align:center;margin:3px 0;font-size:11px;font-weight:600;letter-spacing:2px;direction:ltr;">EXPRESS</div>` : '';

  const safeLogo = ctx.settings.logo_path ? 'file:///' + ctx.settings.logo_path.replace(/\\/g, '/') : '';
  // His own artwork ships with the app, so the slip carries the shop's mark on a
  // fresh install with no logo path set. A logo he picks in ctx.settings still wins.
  // Absolute file:// URL: the receipt prints from a temp document, so a relative
  // path would resolve against the temp folder and show a broken image.
  const logoSrc = safeLogo || new URL('assets/el-tarzy-logo.svg', document.baseURI).href;
  const logoHTML = `<div style="text-align:center;margin-bottom:2px;"><img src="${logoSrc}" style="width:${safeLogo ? '70%' : '46mm'};max-height:${safeLogo ? '40px' : 'none'};object-fit:contain;display:block;margin:0 auto;"></div>`;

  const shopTitle = (ctx.settings.company_name && String(ctx.settings.company_name).trim()) ? String(ctx.settings.company_name).trim() : 'الترزي';
  const phones = [...new Set([ctx.settings.phone, ctx.settings.wa_phone1, ctx.settings.wa_phone2].map(x => (x || '').trim()).filter(Boolean))];
  const addrHTML = ctx.settings.address ? `<div style="text-align:center;font-size:9.5px;font-weight:400;line-height:1.35;word-break:break-word;">العنوان: ${ctx.settings.address}</div>` : '';
  const phoneHTML = phones.length ? `<div style="text-align:center;font-size:9.5px;font-weight:400;line-height:1.35;direction:rtl;">تليفون: <span dir="ltr">${phones.join(' - ')}</span></div>` : '';

  const tailorSelect = document.getElementById('checkoutTailorSelect') || document.getElementById('tailorSelect');
  const custSelect = document.getElementById('customerSelect');
  let tailorName = inv.tailor_name || inv.tailorName;
  if (!tailorName && inv.tailor_id && ctx.employees) {
    const tEmp = ctx.employees.find(e => e.id === parseInt(inv.tailor_id));
    if (tEmp) tailorName = tEmp.name;
  }
  if (!tailorName && tailorSelect && tailorSelect.selectedIndex >= 0) {
    tailorName = tailorSelect.options[tailorSelect.selectedIndex]?.text;
  }
  const tailorHTML = (ctx.settings.show_tailor_name && tailorName && tailorName !== 'اختر الخياط...' && tailorName !== 'بدون خياط' && !tailorName.includes('--'))
    ? row('الخياط:', tailorName) : '';

  let custName = 'عميل نقدي';
  let custPhone = '';
  if (inv.customer_name) {
    custName = inv.customer_name;
    custPhone = inv.customer_phone;
  } else if (inv.customer_id && ctx.customers) {
    const c = ctx.customers.find(x => x.id == inv.customer_id);
    if (c) { custName = c.name; custPhone = c.phone || ''; }
  } else if (custSelect && custSelect.value && ctx.customers) {
    const c = ctx.customers.find(x => x.id == custSelect.value);
    if (c) { custName = c.name; custPhone = c.phone || ''; }
  }
  const hasPhone = ctx.settings.show_customer_phone !== 0 && custPhone && custPhone !== 'null' && String(custPhone).trim() !== '';
  const custPhoneHTML = hasPhone ? row('ت.العميل:', custPhone) : '';

  const notesStr = inv.notes || (document.getElementById('invoiceNotes') ? document.getElementById('invoiceNotes').value : '') || '';
  const invoiceNotesHTML = notesStr ? `<div style="margin-top:3px;font-size:9.5px;font-weight:400;border:1px dashed #000;padding:2px 4px;line-height:1.35;word-break:break-word;">ملاحظات: ${notesStr}</div>` : '';
  const settingsNotesHTML = ctx.settings.receipt_notes ? `<div style="text-align:center;font-size:9px;font-weight:400;margin-top:2px;line-height:1.4;word-break:break-word;">${ctx.settings.receipt_notes}</div>` : '';

  const discTotal = Number(inv.discount_amount || 0) + Number(inv.loyalty_discount || 0);

  const qrHTML = inv.qrDataUrl
    ? `<div style="text-align:center;margin-top:5px;">
         <img src="${inv.qrDataUrl}" style="width:30mm;height:30mm;display:block;margin:0 auto;image-rendering:pixelated;" />
         <div style="font-size:9px;font-weight:700;margin-top:2px;">امسح الكود لمتابعة أو إنهاء الطلب</div>
       </div>`
    : '';

  return `
    <div class="receipt" style="
      width:100%;
      box-sizing:border-box;
      font-family:'IBM Plex Sans Arabic','Tahoma',Arial,sans-serif;
      font-size:11px;
      font-weight:400;
      line-height:1.45;
      color:#000;
      direction:rtl;
      margin:0;
      padding:0;
    ">
      ${logoHTML}
      ${expressLabel}
      ${addrHTML}
      ${phoneHTML}
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      ${row('رقم الفاتورة:', `<b dir="ltr">${invNum}</b>`, true)}
      ${row('التاريخ:', date)}
      ${time ? row('الوقت:', time) : ''}
      ${row('العميل:', custName)}
      ${custPhoneHTML}
      ${tailorHTML}
      ${pickupAt ? row('موعد الاستلام:', fmtPickup(pickupAt), true) : ''}
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      <table style="width:100%;border-collapse:collapse;font-size:10.5px;font-weight:400;table-layout:fixed;line-height:1.35;">
        <colgroup>
          <col style="width:8%;">
          <col style="width:42%;">
          <col style="width:10%;">
          <col style="width:18%;">
          <col style="width:22%;">
        </colgroup>
        <thead><tr style="border-bottom:1.5px solid #000;">
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">#</th>
          <th style="text-align:right;padding:2px 2px;font-weight:500;color:#000;">الصنف</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">كمية</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">السعر</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">الإجمالي</th>
        </tr></thead>
        <tbody>${itemsRows}</tbody>
      </table>
      <div style="border-top:1.5px dashed #000;margin:4px 0 3px;"></div>
      ${row('إجمالي الكمية:', String(totalQty))}
      ${row('الإجمالي:', `${ctx.fmt(inv.subtotal || 0)} ${cur}`)}
      ${row('الخصم:', `${ctx.fmt(discTotal)} ${cur}`)}
      <div style="border-top:2px solid #000;margin:3px 0;"></div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:4px;margin-bottom:3px;font-family:'Aref Ruqaa','IBM Plex Sans Arabic',serif;font-size:17px;font-weight:700;line-height:1.4;">
        <span style="white-space:nowrap;">الصافي:</span><span style="text-align:left;">${ctx.fmt(inv.net_total || 0)} ${cur}</span>
      </div>
      <div style="border-top:2px solid #000;margin:2px 0 4px;"></div>
      ${row('المدفوع:', `${ctx.fmt(inv.amount_paid || 0)} ${cur}`)}
      ${row('الباقي:', `${ctx.fmt(inv.remaining || 0)} ${cur}`)}
      ${invoiceNotesHTML}
      <div style="border-top:1.5px dashed #000;margin:5px 0 3px;"></div>
      <div style="text-align:center;font-family:'Aref Ruqaa','IBM Plex Sans Arabic',serif;font-weight:700;font-size:13px;line-height:1.5;">${ctx.settings.receipt_footer || 'شكراً لثقتكم ، اناقتكم مسؤوليتنا'}</div>
      <div style="text-align:center;font-size:8.5px;font-weight:400;margin-top:2px;line-height:1.4;">المحل غير مسؤول عن الملابس بعد 14 يوم من تاريخ التسليم</div>
      ${settingsNotesHTML}
      ${qrHTML}
    </div>`;
  }
  window.ElReceipt = { build: build };
})();
