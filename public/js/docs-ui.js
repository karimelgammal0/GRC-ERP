// ============================================================
//  شاشة مستندات عامة: قائمة + فلاتر + محرر (رأس + بنود + إجماليات)
// ============================================================
import { entryUnits, toBaseQty } from './units.js';
import { h, GET, POST, PUT, DEL, L, fmt, fq, today, yearStart, table, filterBar, formGrid, fieldInput, pageHead, card, toast, guard, confirmBox, statusBadge, payStatus, byId, nameOf, can } from './core.js';

export function docScreen(cfg) {
  const scope = `${cfg.type}|${cfg.perm || cfg.fixed?.only || cfg.fixed?.kind || cfg.title || ''}`;   // مسودات كل شاشة لوحدها
  const canNewNow = () => !((typeof cfg.canCreate === 'function' ? cfg.canCreate() : cfg.canCreate) === false || (cfg.perm && !can(cfg.perm + '.create')));   // وقت العرض (بيانات المستخدم بتتحمّل بعد تعريف الشاشة)
  const render = function render(root, params = {}) {
    const host = h('div'); root.replaceChildren(host);
    const showList = () => {
      const tableHost = h('div');
      const fields = [{ k: 'from', l: 'من تاريخ', t: 'date' }, { k: 'to', l: 'إلى تاريخ', t: 'date' }, ...(cfg.filters || []),
        { k: 'status', l: 'الحالة', t: 'select', options: [['', 'الكل'], ['posted', 'معتمد'], ['void', 'ملغي'], ...(cfg.statuses || [])] }];
      const load = async (v) => {
        const rows = await GET(`/doc/${cfg.type}`, { ...cfg.fixed, ...v });
        const pcol = cfg.print ? [{ k: '_p', l: '', render: (r) => h('button.btn.sm', { title: 'طباعة', onclick: guard(async (ev) => { ev.stopPropagation(); cfg.print(await GET(`/doc/${cfg.type}/${r.id}`)); }) }, '🖨') }] : [];
        const pcol2 = cfg.print2 ? [{ k: '_p2', l: '', render: (r) => h('button.btn.sm', { title: cfg.print2.title || cfg.print2.label, onclick: guard(async (ev) => { ev.stopPropagation(); cfg.print2.fn(await GET(`/doc/${cfg.type}/${r.id}`)); }) }, cfg.print2.short || '🖨 كميات') }] : [];
        const acol = cfg.rowActions ? [{ k: '_a', l: '', render: (r) => h('span', cfg.rowActions(r, () => fb.run())) }] : [];
        const t = table({ cols: [...cfg.listCols, ...pcol, ...pcol2, ...acol], rows, onRow: (r) => showEditor(r.id), rowClass: (r) => (r.status === 'void' ? 'void' : ''), name: cfg.title, foot: cfg.listFoot, empty: `لا توجد ${cfg.title}` });
        tableHost.replaceChildren(t);
      };
      const dv = (v) => (typeof v === 'function' ? v() : v);
      const fb = filterBar(fields, load, { from: dv(cfg.defaultFrom) ?? yearStart(), to: dv(cfg.defaultTo) ?? today() });
      // تاب Draft: مستندات اتبدأت ولسه متحفظتش (مشتركة بين كل المستخدمين اللي لهم صلاحية على الشاشة)
      const canNew = canNewNow();
      const btnDocs = h('button.btn.sm.primary', { onclick: () => setMode('docs') }, 'المستندات');
      const btnDraft = h('button.btn.sm', { onclick: () => setMode('draft') }, 'مسودات');
      const tabs = canNew ? h('div', { style: { display: 'flex', gap: '8px', margin: '4px 0 10px' } }, btnDocs, btnDraft) : null;
      const draftRows = async () => { const rows = await GET('/doc/drafts', { scope }); btnDraft.textContent = rows.length ? `مسودات (${rows.length})` : 'مسودات'; return rows; };
      const openDraft = (r) => showEditor(null, { ...r.payload }, r.id);
      const loadDrafts = guard(async () => {
        const rows = await draftRows();
        tableHost.replaceChildren(table({ name: 'draft-' + cfg.title, rows, onRow: openDraft, empty: 'لا توجد مسودات', cols: [
          { k: 'date', l: 'التاريخ', text: (r) => r.payload.date || '' },
          { k: 'summary', l: 'المحتوى', text: (r) => r.summary || '' },
          { k: 'user_name', l: 'المستخدم', text: (r) => r.user_name || '' },
          { k: 'updated_at', l: 'آخر تعديل', text: (r) => new Date(r.updated_at).toLocaleString('ar-EG') },
          { k: '_a', l: '', render: (r) => h('span', { style: { display: 'inline-flex', gap: '6px' } },
            h('button.btn.sm.primary', { onclick: (ev) => { ev.stopPropagation(); openDraft(r); } }, 'متابعة'),
            h('button.btn.sm.danger', { onclick: guard(async (ev) => { ev.stopPropagation(); if (!(await confirmBox('حذف المسودة دي نهائياً؟', 'حذف', true))) return; await DEL(`/doc/drafts/${r.id}`); toast('تم حذف المسودة'); loadDrafts(); }) }, 'حذف')) }] }));
      });
      const setMode = (m) => { btnDocs.className = 'btn sm' + (m === 'docs' ? ' primary' : ''); btnDraft.className = 'btn sm' + (m === 'draft' ? ' primary' : ''); fb.style.display = m === 'docs' ? '' : 'none'; if (m === 'docs') fb.run(); else loadDrafts(); };
      if (canNew) draftRows().catch(() => {});
      host.replaceChildren(pageHead(cfg.title, (typeof cfg.canCreate === 'function' ? cfg.canCreate() : cfg.canCreate) === false || (cfg.perm && !can(cfg.perm + '.create')) ? null : (cfg.newButtons ? h('span', { style: { display: 'inline-flex', gap: '8px' } }, cfg.newButtons.map((b) => h('button.btn.primary', { onclick: () => showEditor(null, b.init) }, `＋ ${b.label}`))) : h('button.btn.primary', { onclick: () => showEditor(null) }, `＋ ${cfg.newLabel || 'جديد'}`))), cfg.note ? h('div.note', cfg.note) : null, ...(cfg.hideList ? [] : [tabs, fb]), cfg.beforeTable ? cfg.beforeTable() : null, ...(cfg.hideList ? [] : [tableHost]));
      if (!cfg.hideList) fb.run();
    };

    const showEditor = guard(async (id, init, draftId = null) => {
      const E = cfg.editor;
      const doc = id ? await GET(`/doc/${cfg.type}/${id}`) : null;
      const st = { header: { date: today(), ...(E.defaults?.() || {}), ...(init || {}), ...(doc || {}) }, lines: doc?.lines ? doc.lines.map((l) => ({ ...l })) : (init?.lines ? init.lines : []), doc, ctx: null };
      const hasLines = !!E.lines && (E.lines.show ? E.lines.show(st.header) : true);
      if (!doc && hasLines && !st.lines.length) st.lines = [E.lines.blank?.() || {}];
      const voided = doc?.status === 'void';
      const noEdit = !!cfg.perm && !can(cfg.perm + (doc ? '.edit' : '.create'));
      const locked = !!cfg.lockable && doc?.status === 'posted' && doc.kind !== 'return' && !doc.reopened;
      const readonly = voided || noEdit || locked;
      const ctx = {
        st, get header() { return st.header; }, get lines() { return st.lines; }, doc,
        setHeader(k, v) { st.header[k] = v; hf?.set(k, v); ff?.set(k, v); },
        setLines(arr) { st.lines = arr; drawLines(); updateTotals(); },
        rebuildHeader() { drawHeader(); }, refresh() { refreshComputed(); updateTotals(); }, redrawExtra() { drawExtra(); }, toast,
      };
      st.ctx = ctx;
      const headerHost = h('div'); const footerHost = h('div.lines-foot'); const linesHost = h('div'); const totalsHost = h('div.totals'); const extraHost = h('div');
      let hf = null; let ff = null; let calcCells = [];

      const drawHeader = () => {
        const defs = (typeof E.header === 'function' ? E.header(ctx) : E.header).map((f) => ({
          ...f, readonly: f.readonly || readonly || (doc && f.lockOnEdit),
          onChange: (v) => { st.header[f.k] = v; f.onChange?.(v, ctx); E.onHeader?.(f.k, v, ctx); if (E.rebuildOn?.includes(f.k)) { drawHeader(); } updateTotals(); },
        }));
        hf = formGrid(defs, st.header, E.cols || 3);
        headerHost.replaceChildren(hf.el);
      };

      // حقول تحت البنود (مثلاً المستلم) — بتتحفظ مع الهيدر في نفس الـ payload
      const drawFooter = () => {
        if (!E.footer) return;
        const defs = (typeof E.footer === 'function' ? E.footer(ctx) : E.footer).filter(Boolean).map((f) => ({
          ...f, readonly: f.readonly || readonly || (doc && f.lockOnEdit),
          onChange: (v) => { st.header[f.k] = v; f.onChange?.(v, ctx); E.onHeader?.(f.k, v, ctx); updateTotals(); },
        }));
        ff = formGrid(defs, st.header, E.footerCols || E.cols || 3);
        footerHost.replaceChildren(ff.el);
      };

      const refreshComputed = () => calcCells.forEach(({ td, c, l }) => { const v = c.calc(l, ctx); td.textContent = c.fmt ? c.fmt(v) : (v ?? ''); td.className = 'ro' + (v < 0 ? ' neg' : ''); });
      // حفظ ترتيب المستند المقفول: طلب واحد في المرة، ولو الترتيب اتغير أثناء الحفظ بيتبعت آخر ترتيب
      let ordBusy = false, ordAgain = false;
      const saveOrder = guard(async () => {
        if (ordBusy) { ordAgain = true; return; }
        ordBusy = true;
        try { do { ordAgain = false; await POST(`/doc/${cfg.type}/${id}/order`, { line_ids: st.lines.map((l) => l.id) }); } while (ordAgain); toast('تم حفظ الترتيب'); }
        finally { ordBusy = false; }
      });
      const drawLines = () => {
        if (!hasLines) { linesHost.replaceChildren(); return; }
        calcCells = []; const cols = typeof E.lines.cols === 'function' ? E.lines.cols(ctx) : E.lines.cols;
        const tb = h('tbody');
        // ترتيب يدوي (لو E.lines.movable): سحب من ⠿ أو ▲/▼. المستند المفتوح بيتحفظ ترتيبه مع الحفظ، والمعتمد المقفول ترتيبه بيتحفظ فوراً (الترتيب مابيغيّرش أي قيمة)
        const movable = E.lines.movable && !voided && !noEdit;
        const setOrder = (arr) => { st.lines = arr; st.sort = null; drawLines(); updateTotals(); if (locked) saveOrder(); };
        const moveLine = (i, d) => { const j = i + d; if (j < 0 || j >= st.lines.length) return; const a = [...st.lines]; [a[i], a[j]] = [a[j], a[i]]; setOrder(a); };
        const dragLine = (ev, tr, i) => {
          if (ev.button) return;
          ev.preventDefault(); const rows0 = [...tb.children]; let y = ev.clientY, raf = 0; tr.classList.add('dragging');
          // بنحرّك الصفوف التانية حوالين الصف المسحوب (مش هو) عشان اللمس على الموبايل مايتقطعش
          const place = () => {
            for (let n = tr.nextElementSibling; n; n = tr.nextElementSibling) { const b = n.getBoundingClientRect(); if (y <= b.top + b.height / 2) break; tb.insertBefore(n, tr); }
            for (let p = tr.previousElementSibling; p; p = tr.previousElementSibling) { const b = p.getBoundingClientRect(); if (y >= b.top + b.height / 2) break; tb.insertBefore(p, tr.nextSibling); }
          };
          const tick = () => { const v = y < 70 ? -12 : y > window.innerHeight - 70 ? 12 : 0; if (v) { window.scrollBy(0, v); place(); } raf = requestAnimationFrame(tick); };
          const move = (e) => { if (e.pointerId !== ev.pointerId) return; y = e.clientY; place(); };
          const end = (e) => {
            if (e.pointerId !== ev.pointerId) return;
            cancelAnimationFrame(raf); ['pointermove', 'pointerup', 'pointercancel'].forEach((t) => document.removeEventListener(t, t === 'pointermove' ? move : end)); tr.classList.remove('dragging');
            const now = [...tb.children]; if (e.type === 'pointercancel' || now.indexOf(tr) === i) drawLines(); else setOrder(now.map((x) => st.lines[rows0.indexOf(x)]));
          };
          document.addEventListener('pointermove', move); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', end); raf = requestAnimationFrame(tick);
        };
        // تجميع الأسطر: لو E.lines.groupKey متحدد، الأعمدة اللي عليها merge بتتدمج على أسطر نفس المجموعة (rowspan) وبتتعرض مرة واحدة
        const gk = E.lines.groupKey; let serial = 0, gIdx = 0;
        st.lines.forEach((l, i) => {
          const key = gk ? gk(l) : null;
          const first = !key || i === 0 || gk(st.lines[i - 1]) !== key;
          let span = 1; if (key) for (let j = i + 1; j < st.lines.length && gk(st.lines[j]) === key; j++) span++;
          if (first) serial++;
          if (first) gIdx++;
          const multi = span > 1 || (key && i > 0 && gk(st.lines[i - 1]) === key);
          const tr = h('tr' + (gk ? `.grp-${gIdx % 2 ? 'a' : 'b'}${first ? '.grp-first' : '.grp-cont'}${multi ? '.grp-multi' : ''}` : ''), !movable ? null : h('td.mv',
            h('span.grip', { title: 'اسحب لترتيب الصف', onpointerdown: (ev) => dragLine(ev, tr, i) }, '⠿'), h('b', i + 1),
            h('button.btn.sm', { title: 'تحريك لأعلى', disabled: i === 0, onclick: () => moveLine(i, -1) }, '▲'), h('button.btn.sm', { title: 'تحريك لأسفل', disabled: i === st.lines.length - 1, onclick: () => moveLine(i, 1) }, '▼')),
          cols.map((c) => {
            if (c.merge && !first) return null;
            const td = h('td', { style: c.w || c.minW ? { ...(c.w ? { width: c.w } : {}), ...(c.minW ? { minWidth: c.minW } : {}) } : null });
            if (c.merge && span > 1) td.rowSpan = span;
            if (c.serial) { td.className = 'ro'; td.textContent = serial; return td; }
            if (c.calc) { td.className = 'ro'; calcCells.push({ td, c, l }); td.textContent = c.fmt ? c.fmt(c.calc(l, ctx)) : (c.calc(l, ctx) ?? ''); return td; }
            if (c.render) { td.append(c.render(l, ctx, readonly)); return td; }
            const inp = fieldInput({ ...c, blankIfEmpty: true, filter: c.filter ? (x) => c.filter(x, l, ctx) : undefined, readonly: c.readonly || readonly, combo: c.combo ?? (c.t === 'fk' && c.ref === 'materials'), onChange: (v) => { l[c.k] = v; c.onChange?.(v, l, ctx); E.onLine?.(i, c.k, v, ctx); refreshComputed(); updateTotals(); } }, l[c.k]);
            td.append(inp); return td;
          }),
          readonly || E.lines.fixed ? null : h('td', h('button.del', { title: 'حذف البند', onclick: () => { E.lines.onDelete?.(l, i, ctx); st.lines.splice(i, 1); if (!st.lines.length) st.lines.push(E.lines.blank?.() || {}); drawLines(); updateTotals(); } }, '×')));
          tb.append(tr);
        });
        // ترتيب الأسطر بالضغط على عنوان العمود (لو E.lines.sortable). الأسطر المجمّعة لنفس العامل بتتنقل مع بعض وبتترتب بقيمة أول سطر
        const sortBy = (c) => {
          const dir = st.sort?.c === c.l && st.sort.dir === 1 ? -1 : 1; st.sort = { c: c.l, dir };
          const val = (l) => (c.sortVal ? c.sortVal(l) : c.calc ? c.calc(l, ctx) : c.t === 'fk' ? (byId(c.ref, l[c.k])?.name || '') : c.t === 'number' ? (Number(l[c.k]) || 0) : (l[c.k] ?? ''));
          const groups = []; st.lines.forEach((l, i) => { const k = gk ? gk(l) : null; if (k && i > 0 && gk(st.lines[i - 1]) === k) groups[groups.length - 1].push(l); else groups.push([l]); });
          const cmp = (a, b) => { const x = val(a[0]), y = val(b[0]); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ar', { numeric: true })) * dir; };
          st.lines = groups.sort(cmp).flat(); drawLines(); updateTotals();
        };
        const sortable = (c) => E.lines.sortable && c.l && !c.serial && (!c.render || c.sortVal);
        const tbl = h('table.lines' + (E.lines.center ? '.ctr' : ''), h('thead', h('tr', !movable ? null : h('th', 'ترتيب'), cols.map((c) => (sortable(c)
          ? h('th.sortable', { title: 'اضغط للترتيب', onclick: () => sortBy(c) }, c.l, st.sort?.c === c.l ? (st.sort.dir === 1 ? ' ▲' : ' ▼') : '')
          : h('th', c.l))), readonly || E.lines.fixed ? null : h('th'))), tb);
        linesHost.replaceChildren(E.lines.scrollX ? h('div.lines-scroll', tbl) : tbl,
          readonly || E.lines.fixed ? null : h('div.actions', h('button.btn.sm', { onclick: () => { st.lines.push(E.lines.blank?.() || {}); drawLines(); } }, E.lines.addLabel || '＋ بند'),
            ...(E.tools || []).map((t) => h('button.btn.sm', { onclick: guard(async () => { await t.run(ctx); }) }, t.label))));
      };
      // ---- مسودة تلقائية للمستند الجديد: بتتحفظ على السيرفر بعد كل تعديل وبتظهر في تاب Draft؛ بتتمسح لما المستند يتحفظ
      const draftOn = !doc && !readonly && !cfg.noDraft;
      let baseHdr = null, tmr = null, draftDone = false;
      const lineHas = (l) => { const b = E.lines?.blank?.() || {}; return Object.keys(l).some((k) => !k.startsWith('_') && l[k] != null && l[k] !== '' && l[k] !== b[k]); };
      const draftDirty = () => (st.lines || []).some(lineHas) || !!st.header.notes || (baseHdr !== null && JSON.stringify(st.header) !== baseHdr);
      const putDraft = async () => {
        if (!draftOn || draftDone || !draftDirty()) return;
        const n = (st.lines || []).filter(lineHas).length;
        const summary = cfg.draftSummary ? cfg.draftSummary(ctx, n) : [n ? `${n} بند` : '', st.header.notes || ''].filter(Boolean).join(' — ');
        try { const r = await POST('/doc/drafts', { id: draftId, scope, summary, payload: { ...st.header, lines: st.lines } }); draftId = r.id; } catch { /* المسودة best-effort */ }
      };
      const scheduleDraft = () => { if (!draftOn || baseHdr === null || draftDone) return; clearTimeout(tmr); tmr = setTimeout(() => { tmr = null; putDraft(); }, 1200); };
      const flushDraft = async () => { if (tmr) { clearTimeout(tmr); tmr = null; await putDraft(); } };
      const onVis = () => { if (document.visibilityState === 'hidden') flushDraft(); };
      const onLeave = () => { flushDraft(); stopDraft(); };
      const stopDraft = () => { draftDone = true; clearTimeout(tmr); tmr = null; window.removeEventListener('hashchange', onLeave); document.removeEventListener('visibilitychange', onVis); };
      if (draftOn) { window.addEventListener('hashchange', onLeave); document.addEventListener('visibilitychange', onVis); }
      const leave = async () => { await flushDraft(); stopDraft(); showList(); };
      const updateTotals = () => {
        scheduleDraft();
        if (E.extraLive) drawExtra();
        totalsHost.replaceChildren(...(E.totals?.(ctx) || []).map(([l, v, cls]) => h('div' + (cls ? '.' + cls : ''), h('small', l), h('b', v))));
      };
      const extraCard = E.extra ? card(E.extraTitle || null, extraHost) : null;
      const drawExtra = () => { if (!E.extra) return; const v = E.extra(ctx); extraHost.replaceChildren(...(v ? [v] : [])); extraCard.style.display = v ? '' : 'none'; };

      const save = guard(async () => {
        const v = { ...hf.values(), ...(ff ? ff.values() : {}) }; const payload = { ...st.header, ...v, lines: st.lines.map(({ ...l }) => l) };
        E.prepare?.(payload, ctx);
        const saved = id ? await PUT(`/doc/${cfg.type}/${id}`, payload) : await POST(`/doc/${cfg.type}`, payload);
        stopDraft(); if (draftId) { try { await DEL(`/doc/drafts/${draftId}`); } catch { /* مش مؤثر */ } }
        toast(`تم الحفظ — ${saved.no}`); E.afterSave?.(saved); showList();
      });
      const reopenIt = guard(async () => {
        if (!(await confirmBox(`إعادة فتح ${cfg.noun} ${doc.no} للتعديل؟ بعد حفظ التعديل بيتقفل تاني تلقائياً.`, 'إعادة فتح'))) return;
        await POST(`/doc/${cfg.type}/${id}/reopen`); toast('تم فتح الإذن للتعديل'); showEditor(id);
      });
      const restoreIt = guard(async () => {
        if (!(await confirmBox(`استرجاع ${cfg.noun} ${doc.no}؟ هيرجع معتمد وتتعاد حركة المخزون والقيود.`, 'استرجاع المستند'))) return;
        await POST(`/doc/${cfg.type}/${id}/restore`); toast('تم الاسترجاع'); showEditor(id);
      });
      const voidIt = guard(async () => {
        if (!(await confirmBox(`إلغاء ${cfg.noun} ${doc.no}؟ سيتم عكس أثره على المخزون والحسابات.`, 'إلغاء المستند', true))) return;
        await POST(`/doc/${cfg.type}/${id}/void`); toast('تم الإلغاء'); showList();
      });

      // رقم المستند: للجديد بنعرض الرقم المتوقع (cfg.nextNoKey)، والتحديد النهائي بيتم عند الحفظ
      const nounNow = cfg.nounOf?.(st.header) || cfg.noun, noKey = typeof cfg.nextNoKey === 'function' ? cfg.nextNoKey(st.header) : cfg.nextNoKey;
      const noEl = h('span.doc-no', doc ? doc.no : (cfg.newDocTitle || `${nounNow} جديد`));
      if (!doc && noKey) GET('/helpers/next-no', { key: noKey }).then((r) => { if (r?.no) { noEl.textContent = `${cfg.newDocTitle || `${nounNow} جديد`} — رقم ${r.no}`; noEl.title = 'الرقم يتأكد نهائياً عند الحفظ'; } }).catch(() => {});
      drawHeader(); drawFooter(); drawLines(); updateTotals(); drawExtra();
      if (E.afterOpen) setTimeout(() => E.afterOpen(ctx), 0);
      host.replaceChildren(
        h('div.crumb', h('a', { href: '#', onclick: (e) => { e.preventDefault(); leave(); } }, '← ' + cfg.title)),
        h('div.doc-head', noEl, doc ? statusBadge(payStatus(doc)) : null, h('span.grow'),
          doc || cfg.printDraft ? h('button.btn.sm', { onclick: () => (doc ? (cfg.print ? cfg.print(cfg.printScreenOrder ? { ...doc, lines: st.lines.filter((l) => !(E.blank ? E.blank(l) : false)) } : doc) : window.print()) : cfg.printDraft(ctx)) }, '🖨 طباعة') : null,
          doc && cfg.print2 ? h('button.btn.sm', { onclick: () => cfg.print2.fn(doc) }, cfg.print2.label) : null,
          locked && can(cfg.perm + '.reopen') ? h('button.btn.sm', { onclick: reopenIt }, '🔓 إعادة فتح') : null,
          doc && !voided && cfg.canVoid !== false && (!cfg.perm || can(cfg.perm + '.void')) ? h('button.btn.sm.danger', { onclick: voidIt }, 'إلغاء المستند') : null),
        locked ? h('div.note.keep', 'الإذن معتمد ومقفول للتعديل. لإضافة بنود أنشئ إذن جديد' + (can(cfg.perm + '.reopen') ? '، أو اضغط «إعادة فتح» للتعديل عليه.' : '، أو اطلب من صاحب الصلاحية إعادة فتحه.')) : null,
        cfg.lockable && doc?.reopened && !voided ? h('div.note.bad', 'الإذن مفتوح للتعديل — بعد حفظ التعديل بيتقفل تاني.') : null,
        voided ? h('div.note.bad', 'هذا المستند ملغي — للعرض فقط.', doc && cfg.canVoid !== false && (!cfg.perm || can(cfg.perm + '.void')) ? h('button.btn.sm', { style: { marginInlineStart: '12px' }, onclick: restoreIt }, 'استرجاع المستند') : null) : noEdit ? h('div.note', 'عرض فقط — ليس لديك صلاحية التعديل على هذا المستند.') : null,
        doc && !readonly ? h('div.note', 'تعديل المستند يعكس أثره القديم ويرحّل الجديد تلقائياً (المخزون والتكلفة والقيود).') : null,
        E.intro ? h('div.note', E.intro) : null,
        card(null, headerHost), hasLines ? card(E.lines.title || 'البنود', linesHost, E.footer ? footerHost : null) : (E.footer ? card(null, footerHost) : null), extraCard,
        h('div.card', totalsHost),
        readonly ? (E.buttons ? h('div.actions', E.buttons(ctx)) : null) : h('div.actions', h('button.btn.primary', { onclick: save }, doc ? 'حفظ التعديل' : 'حفظ واعتماد'), h('button.btn', { onclick: leave }, 'رجوع'), ...(E.buttons?.(ctx) || [])));
      if (E.onOpen) await E.onOpen(ctx);
      baseHdr = JSON.stringify(st.header);
    });

    if (params.new) showEditor(null, params.init || (params.pre_sheet || params.pre_run ? { kind: params.kind, ...(params.pre_sheet ? { pre_sheet: Number(params.pre_sheet) } : {}), ...(params.pre_run ? { pre_run: Number(params.pre_run) } : {}) } : undefined)); else if (params.id) showEditor(Number(params.id)); else showList();
  };
  // بيانات بتستخدمها لوحة الوصول السريع عشان تعرض زر «جديد» لو المستخدم يقدر ينشئ
  render.newInfo = (typeof cfg.canCreate === 'function' ? cfg.canCreate() : cfg.canCreate) === false ? null : { label: cfg.newLabel || `${cfg.noun} جديد`, perm: cfg.perm };
  return render;
}

// حقول جاهزة مشتركة
export const dateF = { k: 'date', l: 'التاريخ', t: 'date', req: 1 };
export const notesF = { k: 'notes', l: 'ملاحظات', t: 'text', wide: true };
/** عمود الكمية في أسطر المستندات: لو الصنف ليه وحدات فرعية/رئيسية مرتبطة، بتقدر تدخل الكمية بأي وحدة منهم
 *  والقيمة المحفوظة (qty) دايماً بوحدة الصنف الأساسية. (_eu/_ev حالة واجهة فقط ومبتتحفظش) */
export const qtyCol = ({ l = 'الكمية', w = '130px' } = {}) => ({
  k: 'qty', l, w,
  render(line, ctx, readonly) {
    const baseId = byId('materials', line.material_id)?.unit_id;
    const opts = entryUnits(L.units || [], baseId);
    const baseName = opts[0]?.name || '';
    const cur = opts.find((o) => o.id === line._eu) || opts[0];
    const shown = cur && cur.toBase !== 1 && line._ev !== undefined ? line._ev : line.qty;
    const inp = h('input', { type: 'number', step: 'any', min: 0, value: shown ?? '' });
    const hint = h('small.muted');
    const sel = opts.length > 1 ? h('select', { style: { minWidth: '70px' } }, opts.map((o) => h('option', { value: o.id, selected: o.id === cur.id }, o.name))) : null;
    const curOpt = () => (sel ? opts.find((o) => o.id === Number(sel.value)) : opts[0]) || { toBase: 1 };
    const sync = () => {
      const o = curOpt(); const v = inp.value === '' ? null : Number(inp.value);
      line._eu = o.id; line._ev = v; line.qty = v === null ? null : (o.toBase === 1 ? v : toBaseQty(v, o.toBase));
      hint.textContent = o.toBase !== 1 && line.qty !== null ? `= ${fq(line.qty)} ${baseName}` : '';
      ctx.refresh();
    };
    inp.onchange = sync; if (sel) sel.onchange = sync;
    if (readonly) { inp.setAttribute('readonly', ''); inp.setAttribute('disabled', ''); sel?.setAttribute('disabled', ''); }
    if (cur && cur.toBase !== 1 && line.qty !== null && line.qty !== undefined) hint.textContent = `= ${fq(line.qty)} ${baseName}`;
    return h('div.qty-entry', inp, sel, hint);
  },
});
/** لما الصنف تتغير: ارجع لوحدة الصنف وأعد رسم الأسطر (قائمة الوحدات بتتغير) */
export const matChange = (v, l, ctx) => { l._eu = null; l._ev = undefined; ctx.setLines(ctx.lines); };
export const total = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
export { fmt, fq, nameOf, byId };
