// اسأل نظامك — الشات اللي بيسأل بالمصري على داتابيز المحل.
//
// مفيش رقم مكتوب في الشاشة: كل إجابة بتيجي من النواة (database/ask.js) وهي اللي
// بتقرا من الداتابيز. الشاشة بس بتعرض الإجابة، وتحتها السؤال اتفهم إزاي
// والاستعلام اللي جاب الرقم، عشان أي رقم يتشاف مصدره على طول.
'use strict';

(function () {
  const thread = document.getElementById('askThread');
  const chipsEl = document.getElementById('askChips');
  const form = document.getElementById('askForm');
  const input = document.getElementById('askInput');
  const scroll = document.getElementById('askScroll');
  const empty = document.getElementById('askEmpty');
  const panel = document.getElementById('askCatalog');
  const panelBody = document.getElementById('askCatalogBody');

  const ICON_SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4 4"></path></svg>';

  let CATALOG = [];

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  }

  function toBottom() {
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  function askBubble(text) {
    const wrap = el('div', 'ask-msg ask-q');
    const p = el('p');
    p.textContent = text;
    wrap.appendChild(p);
    thread.appendChild(wrap);
    toBottom();
  }

  function typing() {
    const wrap = el('div', 'ask-msg');
    const card = el('div', 'ask-card');
    card.appendChild(el('div', 'ask-typing', '<span></span><span></span><span></span>'));
    wrap.appendChild(card);
    thread.appendChild(wrap);
    toBottom();
    return wrap;
  }

  function chip(text, cls) {
    const b = el('button', 'ask-chip' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', function () { ask(text); });
    return b;
  }

  // ─── قايمة كل الأسئلة ────────────────────────────────────────────────────
  async function openCatalog() {
    if (!panel) return;
    panel.hidden = false;
    if (!CATALOG.length) {
      // القايمة بتيجي مع الاقتراحات؛ لو مش موجودة بنطلبها تاني بدل ما نعرض شاشة فاضية
      renderCatalog();
      try {
        const res = await window.ask.suggest();
        if (res && res.success && res.data && (res.data.catalog || []).length) {
          CATALOG = res.data.catalog;
          renderCatalog();
        }
      } catch (e) {}
      return;
    }
    renderCatalog();
  }
  function closeCatalog() { if (panel) panel.hidden = true; }

  function renderCatalog() {
    if (!panelBody) return;
    panelBody.innerHTML = '';
    (CATALOG || []).forEach(function (g) {
      const box = el('div', 'ask-cat-group');
      box.appendChild(el('div', 'ask-cat-title', esc(g.name)));
      const wrap = el('div', 'ask-cat-qs');
      (g.questions || []).forEach(function (q) {
        const b = el('button', 'ask-cat-q');
        b.type = 'button';
        b.textContent = q;
        b.addEventListener('click', function () { closeCatalog(); ask(q); });
        wrap.appendChild(b);
      });
      box.appendChild(wrap);
      panelBody.appendChild(box);
    });
    if (!(CATALOG || []).length) {
      panelBody.appendChild(el('div', 'ask-cat-title', 'مش قادر أجيب القايمة دلوقتي'));
    }
  }

  function renderAnswer(a) {
    const wrap = el('div', 'ask-msg');
    const card = el('div', 'ask-card');

    if (a.kind !== 'help' && a.kind !== 'error' && a.kind !== 'denied') {
      card.appendChild(el('div', 'ask-kicker', esc(a.title)));
      const isNum = /^[\d,]+$/.test(a.value || '');
      const fig = el('div', 'ask-figure' + (isNum ? '' : ' name'));
      const num = el('span', 'num');
      // الرقم بيظهر زي ما هو على طول: صاحب المحل بيقرا الرقم مش بيتفرج على حركة
      num.textContent = a.value || '';
      fig.appendChild(num);
      if (a.unit) fig.appendChild(el('span', 'unit', esc(a.unit)));
      card.appendChild(fig);
      if (a.caption) card.appendChild(el('div', 'ask-caption', esc(a.caption)));
    } else {
      card.appendChild(el('div', 'ask-kicker', esc(a.title)));
      card.appendChild(el('div', 'ask-caption', esc(a.caption)));
    }

    if (a.rows && a.rows.length) {
      const rows = el('div', 'ask-rows');
      a.rows.forEach(function (r) {
        const row = el('div', 'ask-row');
        const lbl = el('span', 'lbl');
        lbl.textContent = r.label;
        if (r.sub) lbl.appendChild(el('small', '', esc(r.sub)));
        const val = el('span', 'val');
        val.textContent = r.value;
        row.appendChild(lbl);
        row.appendChild(val);
        rows.appendChild(row);
      });
      card.appendChild(rows);
    }

    // مفيش طريق مسدود: أقرب أسئلة + القايمة كلها
    if (a.kind === 'help' || a.kind === 'error' || a.kind === 'denied') {
      if (a.catalog && a.catalog.length) CATALOG = a.catalog;
      if (a.followups && a.followups.length) {
        card.appendChild(el('div', 'ask-sub', 'يمكن تقصد:'));
        const box = el('div', 'ask-suggest');
        a.followups.forEach(function (q) { box.appendChild(chip(q)); });
        card.appendChild(box);
      }
      const all = el('button', 'ask-all-btn', 'شوف كل الأسئلة');
      all.type = 'button';
      all.addEventListener('click', openCatalog);
      card.appendChild(all);
    }

    wrap.appendChild(card);

    // تحت كل إجابة: السؤال اتفهم إزاي + الاستعلام اللي جاب الرقم
    if (a.kind !== 'help' && a.kind !== 'error' && a.kind !== 'denied' && a.understood) {
      const lookup = el('div', 'ask-lookup');
      lookup.innerHTML = ICON_SEARCH + '<span>سألت عن: ' + esc(a.understood) + '</span><span class="sp"></span>';
      if (a.sql) {
        const btn = el('button', 'ask-sqlbtn', 'شوف الاستعلام');
        btn.type = 'button';
        lookup.appendChild(btn);
        const pre = el('pre', 'ask-sql');
        pre.textContent = a.sql;
        pre.hidden = true;
        wrap.appendChild(lookup);
        wrap.appendChild(pre);
        btn.addEventListener('click', function () {
          pre.hidden = !pre.hidden;
          btn.textContent = pre.hidden ? 'شوف الاستعلام' : 'اخفي الاستعلام';
        });
        thread.appendChild(wrap);
        toBottom();
        return;
      }
      wrap.appendChild(lookup);
    }

    thread.appendChild(wrap);
    toBottom();
  }

  async function ask(question) {
    const q = String(question || '').trim();
    if (!q) return;
    if (empty && empty.parentNode) empty.remove();
    askBubble(q);
    input.value = '';
    const t = typing();
    try {
      const res = await window.ask.question(q);
      t.remove();
      if (!res || !res.success) {
        renderAnswer({
          kind: 'help', title: 'مش قادر أسأل دلوقتي',
          caption: (res && res.error) || 'حصلت مشكلة، جرّب تاني.',
          rows: [], followups: []
        });
        return;
      }
      renderAnswer(res.data);
    } catch (e) {
      t.remove();
      renderAnswer({
        kind: 'help', title: 'مش قادر أسأل دلوقتي',
        caption: String((e && e.message) || e), rows: [], followups: []
      });
    }
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    ask(input.value);
  });

  const openBtn = document.getElementById('askAllBtn');
  if (openBtn) openBtn.addEventListener('click', openCatalog);
  const closeBtn = document.getElementById('askCatalogClose');
  if (closeBtn) closeBtn.addEventListener('click', closeCatalog);
  if (panel) {
    panel.addEventListener('click', function (e) {
      if (e.target === panel) closeCatalog();
    });
  }

  async function boot() {
    try {
      const res = await window.ask.suggest();
      const info = (res && res.success && res.data) ? res.data : {};
      if (info.today) {
        document.getElementById('askToday').textContent = (info.shop ? info.shop + ' · ' : '') + info.today;
      }
      CATALOG = info.catalog || [];
      (info.questions || []).forEach(function (q) { chipsEl.appendChild(chip(q)); });
    } catch (e) { /* الشيبس اختيارية */ }
    input.focus();
  }

  boot();
})();
