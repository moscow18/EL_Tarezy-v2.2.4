'use strict';

// استيراد العملاء — the file is read in the main process, shown here row by
// row, and only the rows marked new are written. Nothing is guessed: a row the
// shop already has is marked as a duplicate with the reason, and the same phone
// twice inside one file is only imported once.

let pickedFile = null;
let previewRows = [];

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const STATUS_AR = { new: 'جديد', duplicate: 'مكرر', invalid: 'ناقص' };

async function chooseFile() {
  const res = await window.electron.showOpenDialog({
    title: 'اختار ملف العملاء',
    properties: ['openFile'],
    filters: [{ name: 'Excel / CSV', extensions: ['xlsx', 'csv', 'txt'] }]
  });
  if (!res || res.canceled || !res.filePaths || !res.filePaths.length) return;
  pickedFile = res.filePaths[0];
  document.getElementById('fileName').textContent = pickedFile.split(/[\\/]/).pop();
  await loadPreview();
}

async function loadPreview() {
  const tbody = document.getElementById('rows');
  tbody.innerHTML = '<tr><td colspan="6" class="empty">بنتأكد من الملف...</td></tr>';
  document.getElementById('counts').innerHTML = '';
  const res = await window.imports.preview(pickedFile);
  if (!res || !res.success) {
    previewRows = [];
    tbody.innerHTML = `<tr><td colspan="6" class="empty">${esc((res && res.error) || 'مش قادرين نقرا الملف')}</td></tr>`;
    document.getElementById('commitBtn').disabled = true;
    return;
  }
  previewRows = res.data || [];
  const count = (s) => previewRows.filter(r => r.status === s).length;
  const fresh = count('new'), dup = count('duplicate'), bad = count('invalid');
  document.getElementById('counts').innerHTML = `
    <div class="cnt new">هيتضاف<b>${fresh}</b></div>
    <div class="cnt dup">مكرر (مش هيتضاف)<b>${dup}</b></div>
    <div class="cnt bad">ناقص (مش هيتضاف)<b>${bad}</b></div>
    <div class="cnt">إجمالي السطور<b>${previewRows.length}</b></div>`;
  document.getElementById('commitBtn').disabled = fresh === 0;

  if (!previewRows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty">الملف مفيهوش سطور</td></tr>';
    return;
  }
  tbody.innerHTML = previewRows.map(r => `
    <tr>
      <td>${r.line}</td>
      <td>${esc(r.name) || '—'}</td>
      <td class="phone">${esc(r.phone) || '—'}</td>
      <td>${Number(r.balance || 0) ? Number(r.balance).toFixed(2) : '—'}</td>
      <td><span class="st ${r.status}">${STATUS_AR[r.status] || r.status}</span></td>
      <td style="color:#8a8a8a">${esc(r.reason) || ''}</td>
    </tr>`).join('');
}

async function commitImport() {
  if (!pickedFile) return;
  const fresh = previewRows.filter(r => r.status === 'new').length;
  const ok = await Swal.fire({
    title: 'استيراد ' + fresh + ' عميل',
    html: `<div style="font-size:13px;line-height:2;text-align:right">
      هيتضاف <b>${fresh}</b> عميل جديد، والسطور المكررة أو الناقصة مش هتتلمس.<br/>
      الاستيراد بيتسجل في سجل العمليات باسمك.
    </div>`,
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: 'استورد',
    cancelButtonText: 'إلغاء',
    confirmButtonColor: '#111'
  });
  if (!ok.isConfirmed) return;
  const res = await window.imports.commit(pickedFile);
  if (!res || !res.success) {
    Swal.fire({ title: 'الاستيراد وقف', text: (res && res.error) || 'حصل خطأ', icon: 'error', confirmButtonColor: '#111' });
    return;
  }
  await Swal.fire({
    title: 'تم الاستيراد',
    html: `<div style="font-size:13px;line-height:2;text-align:right">
      اتضاف <b>${res.data.inserted}</b> عميل جديد، واتخطى <b>${res.data.skipped}</b> سطر مكرر أو ناقص.
    </div>`,
    icon: 'success',
    confirmButtonColor: '#111'
  });
  pickedFile = null;
  document.getElementById('fileName').textContent = 'مفيش ملف مختار';
  document.getElementById('commitBtn').disabled = true;
  document.getElementById('counts').innerHTML = '';
  document.getElementById('rows').innerHTML = '<tr><td colspan="6" class="empty">اختار ملف تاني لو محتاج</td></tr>';
}
