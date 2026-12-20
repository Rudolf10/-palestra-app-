'use strict';
/* Palestra – registro allenamenti (PWA offline). Tutti i dati restano sul dispositivo (IndexedDB). */

// ---------- Utilità ----------
const $ = sel => document.querySelector(sel);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const fmtNum = (x, d = 1) => (x == null || isNaN(x)) ? '—' : round(x, d).toLocaleString('it-IT', { maximumFractionDigits: d });
const parseNum = s => { const v = parseFloat(String(s).replace(',', '.')); return isNaN(v) ? null : v; };
const fmtDate = iso => new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit' });
const fmtDateLong = iso => new Date(iso).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = iso => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const plur = (n, uno, molti) => `${n} ${n === 1 ? uno : molti}`;
const byOrder = (a, b) => a.ordine - b.ordine || a.nome.localeCompare(b.nome);

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- Database (IndexedDB) ----------
const STORES = ['gruppi', 'esercizi', 'allenamenti', 'svolti', 'serie'];
const S = { db: null, meta: {} };
STORES.forEach(s => (S[s] = new Map()));

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('palestra', 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      STORES.forEach(s => db.createObjectStore(s, { keyPath: 'id' }));
      db.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function reqAll(store) {
  return new Promise((res, rej) => {
    const r = S.db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function loadAll() {
  for (const s of STORES) { S[s].clear(); (await reqAll(s)).forEach(o => S[s].set(o.id, o)); }
  S.meta = {}; (await reqAll('meta')).forEach(m => (S.meta[m.key] = m.value));
}
// Scrittura immediata: memoria + database. Ogni modifica è salvata subito.
function write(ops) {
  return new Promise((res, rej) => {
    const names = [...new Set(ops.map(o => o[1]))];
    const tx = S.db.transaction(names, 'readwrite');
    for (const [op, store, val] of ops) {
      if (op === 'put') { tx.objectStore(store).put(val); if (store !== 'meta') S[store].set(val.id, val); else S.meta[val.key] = val.value; }
      else if (op === 'del') { tx.objectStore(store).delete(val); S[store].delete(val); }
      else if (op === 'clear') { tx.objectStore(store).clear(); if (store === 'meta') S.meta = {}; else S[store].clear(); }
    }
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => { toast('Errore di salvataggio'); rej(tx.error); };
  });
}
const put = (store, val) => write([['put', store, val]]);
const del = (store, id) => write([['del', store, id]]);
const setMeta = (key, value) => write([['put', 'meta', { key, value }]]);

// ---------- Query e calcoli ----------
const gruppiOrdinati = (archiviati = false) => [...S.gruppi.values()].filter(g => !!g.archiviato === archiviati).sort(byOrder);
const eserciziDi = (gid, archiviati = false) => [...S.esercizi.values()].filter(e => e.gruppoId === gid && !!e.archiviato === archiviati).sort(byOrder);
const allenamentoInCorso = () => [...S.allenamenti.values()].find(a => a.stato === 'in_corso');
const conclusi = () => [...S.allenamenti.values()].filter(a => a.stato === 'concluso').sort((a, b) => b.inizio.localeCompare(a.inizio));
const svoltiDi = aid => [...S.svolti.values()].filter(s => s.allenamentoId === aid).sort((a, b) => a.ordine - b.ordine);
const serieDi = sid => [...S.serie.values()].filter(x => x.svoltoId === sid).sort((a, b) => a.n - b.n);
const confermate = sid => serieDi(sid).filter(x => x.confermata);

// Massimale stimato (Epley): solo serie con 1–10 ripetizioni; con 1 ripetizione vale il carico.
function e1rm(kg, rip) {
  if (!(rip >= 1) || rip > 10 || kg == null) return null;
  return rip === 1 ? kg : kg * (1 + rip / 30);
}
function statsSerie(sets) {
  if (!sets.length) return { max: null, volume: 0, e1rm: null };
  const stime = sets.map(s => e1rm(s.kg, s.rip)).filter(v => v != null);
  return {
    max: Math.max(...sets.map(s => s.kg)),
    volume: sets.reduce((t, s) => t + s.kg * s.rip, 0),
    e1rm: stime.length ? Math.max(...stime) : null,
  };
}
// Sessioni concluse di un esercizio (più recenti prima), con le sole serie confermate.
function sessioniEsercizio(esId) {
  const out = [];
  for (const a of conclusi()) {
    for (const sv of svoltiDi(a.id)) {
      if (sv.esercizioId !== esId) continue;
      const sets = confermate(sv.id);
      if (sets.length) out.push({ allenamento: a, svolto: sv, sets });
    }
  }
  return out;
}
// "Ultima volta": ultimo allenamento concluso, precedente a quello indicato, con serie confermate.
function ultimaVolta(esId, rif) {
  return sessioniEsercizio(esId).find(s => s.allenamento.id !== rif?.id && (!rif || s.allenamento.inizio < rif.inizio)) || null;
}
const riassunto = sets => sets.map(s => `${fmtNum(s.kg, 2)}×${s.rip}`).join(' · ');
const nomeGruppi = ids => ids.map(id => S.gruppi.get(id)?.nome).filter(Boolean).join(' + ') || 'Allenamento';

// ---------- Navigazione ----------
const NAV = { tab: 'allenamento', stack: [] };
function rootFor(tab) {
  if (tab === 'allenamento') { const a = allenamentoInCorso(); return a ? { s: 'workout', p: { id: a.id } } : { s: 'start', p: {} }; }
  return tab === 'storico' ? { s: 'history', p: {} } : { s: 'groups', p: {} };
}
function saveNav() { try { localStorage.setItem('nav', JSON.stringify(NAV)); } catch (e) { /* ignora */ } }
function setTab(tab) { NAV.tab = tab; NAV.stack = [rootFor(tab)]; render(); }
function go(s, p = {}) { NAV.stack.push({ s, p }); render(); window.scrollTo(0, 0); }
function back() { if (NAV.stack.length > 1) NAV.stack.pop(); else NAV.stack = [rootFor(NAV.tab)]; render(); }
function replace(s, p = {}) { NAV.stack[NAV.stack.length - 1] = { s, p }; render(); }

function topbar(title, { backBtn = NAV.stack.length > 1 } = {}) {
  const tb = $('#topbar'); tb.className = backBtn ? 'inline' : 'large';
  tb.innerHTML = backBtn
    ? `<button class="back" data-act="back"><svg viewBox="0 0 12 20" width="12" height="20"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Indietro</button><h1>${esc(title)}</h1><span class="spacer"></span>`
    : `<h1>${esc(title)}</h1>`;
}

function render() {
  if (!NAV.stack.length) NAV.stack = [rootFor(NAV.tab)];
  const cur = NAV.stack[NAV.stack.length - 1];
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === NAV.tab));
  const fn = SCREENS[cur.s];
  let html = fn ? fn(cur.p) : null;
  if (html == null) { NAV.stack = [rootFor(NAV.tab)]; return render(); } // riferimento non più valido
  $('#view').innerHTML = html;
  saveNav();
}

// ---------- Schermate ----------
const SCREENS = {};
const grp = (html, cls = '') => html ? `<div class="group ${cls}">${html}</div>` : '';
const CHEV = '<svg class="chev" viewBox="0 0 8 14" width="8" height="14"><path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const rowBtn = (label, act, attrs = '', cls = '') => `<button class="row-btn ${cls}" data-act="${act}" ${attrs}>${label}</button>`;

function bannerBackup() {
  if (!conclusi().length) return '';
  const last = S.meta.ultimoBackup;
  const giorni = last ? Math.floor((Date.now() - new Date(last)) / 864e5) : null;
  if (giorni != null && giorni <= 14) return '';
  return `<div class="banner"><div class="banner-title">${last ? `Ultimo backup ${giorni} giorni fa` : 'Nessun backup'}</div>
    <div class="muted">I dati sono solo su questo iPhone. Salvane una copia su iCloud Drive.</div>
    <button class="link" data-act="backup">Fai il backup ora</button></div>`;
}

// --- Allenamento: scelta gruppi
SCREENS.start = () => {
  topbar('Allenamento', { backBtn: false });
  const gruppi = gruppiOrdinati();
  if (!gruppi.length) return `<div class="empty">Non hai ancora creato gruppi ed esercizi.
    <button class="btn primary" data-act="tab" data-tab="esercizi">Imposta gli esercizi</button></div>`;
  const sel = NAV.sel || (NAV.sel = []);
  const chips = gruppi.map(g => {
    const n = eserciziDi(g.id).length;
    return `<button class="chip ${sel.includes(g.id) ? 'on' : ''}" data-act="toggleSel" data-id="${g.id}">${esc(g.nome)}<span class="chip-n">${n}</span></button>`;
  }).join('');
  const nEs = sel.reduce((t, id) => t + eserciziDi(id).length, 0);
  return `${bannerBackup()}<h2>Cosa alleni oggi?</h2><div class="chips">${chips}</div>
    <button class="btn primary" style="margin-top:24px" data-act="startWorkout" ${sel.length ? '' : 'disabled'}>
      ${sel.length ? `Inizia · ${nEs} esercizi` : 'Scegli almeno un gruppo'}</button>`;
};

// --- Allenamento: lista esercizi (in corso o in modifica)
function eserciziAllenamento(a) {
  const svolti = svoltiDi(a.id);
  const ids = [];
  for (const gid of a.gruppiIds) for (const e of eserciziDi(gid)) ids.push(e.id);
  for (const sv of svolti) if (!ids.includes(sv.esercizioId)) ids.push(sv.esercizioId);
  return ids.filter(id => S.esercizi.has(id)).map(id => ({ es: S.esercizi.get(id), sv: svolti.find(s => s.esercizioId === id) }));
}

SCREENS.workout = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a) return null;
  const inCorso = a.stato === 'in_corso';
  topbar(nomeGruppi(a.gruppiIds), { backBtn: !inCorso });
  const items = eserciziAllenamento(a).map(({ es, sv }) => {
    const n = sv ? confermate(sv.id).length : 0;
    const uv = ultimaVolta(es.id, a);
    return `<button class="list-item" data-act="openExercise" data-es="${es.id}">
      <span class="dot ${n ? 'on' : ''}"></span>
      <div class="grow"><div class="title">${esc(es.nome)}</div>
      <div class="sub">${uv ? `${fmtDate(uv.allenamento.inizio)} · ${riassunto(uv.sets)}` : 'Mai fatto'}</div></div>
      ${n ? `<span class="badge done">${n} serie</span>` : ''}${CHEV}</button>`;
  }).join('');
  return `<div class="caption">${inCorso ? `Iniziato alle ${fmtTime(a.inizio)}` : `Modifica · ${fmtDateLong(a.inizio)}`}</div>
    ${grp(items) || '<div class="empty">Nessun esercizio nei gruppi scelti.</div>'}
    ${grp(rowBtn('Aggiungi esercizio', 'go', `data-s="addExercise" data-id="${a.id}"`))}
    <h2>Nota</h2>
    <textarea data-input="notaAll" data-id="${a.id}" placeholder="Nota sull'allenamento">${esc(a.nota)}</textarea>
    ${inCorso
      ? `<button class="btn primary" style="margin-top:24px" data-act="finish" data-id="${a.id}">Termina allenamento</button>
         <button class="btn plain danger" data-act="discard" data-id="${a.id}">Annulla allenamento</button>`
      : `<button class="btn primary" style="margin-top:24px" data-act="finishEdit" data-id="${a.id}">Fine</button>`}`;
};

SCREENS.addExercise = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a) return null;
  topbar('Aggiungi esercizio');
  const presenti = eserciziAllenamento(a).map(x => x.es.id);
  const blocchi = gruppiOrdinati().map(g => {
    const es = eserciziDi(g.id).filter(e => !presenti.includes(e.id));
    if (!es.length) return '';
    return `<h2>${esc(g.nome)}</h2>` + grp(es.map(e => `<button class="list-item" data-act="addToWorkout" data-id="${a.id}" data-es="${e.id}">
      <div class="grow title">${esc(e.nome)}</div><span class="plus">+</span></button>`).join(''));
  }).join('');
  return blocchi || '<div class="empty">Tutti gli esercizi sono già nella lista.</div>';
};

// --- Inserimento serie
SCREENS.exercise = ({ sv: svId }) => {
  const sv = S.svolti.get(svId); if (!sv) return null;
  const es = S.esercizi.get(sv.esercizioId), a = S.allenamenti.get(sv.allenamentoId);
  if (!es || !a) return null;
  topbar(es.nome);
  const uv = ultimaVolta(es.id, a);
  const sets = serieDi(sv.id).map((x, i) => `
    <div class="set ${x.confermata ? 'confirmed' : ''}" data-set="${x.id}">
      <div class="set-head"><span class="set-n">Serie ${i + 1}</span><button class="del" data-act="delSet" data-id="${x.id}">Elimina</button></div>
      <div class="set-body"><div class="steppers">
        <div class="stepper"><button data-act="step" data-id="${x.id}" data-f="kg" data-d="-1" aria-label="meno">−</button>
          <label class="field"><input inputmode="decimal" data-input="kg" data-id="${x.id}" value="${x.kg == null ? '' : fmtNum(x.kg, 2)}" placeholder="0"><span class="unit">kg</span></label>
          <button data-act="step" data-id="${x.id}" data-f="kg" data-d="1" aria-label="più">+</button></div>
        <div class="stepper"><button data-act="step" data-id="${x.id}" data-f="rip" data-d="-1" aria-label="meno">−</button>
          <label class="field"><input inputmode="numeric" data-input="rip" data-id="${x.id}" value="${x.rip == null ? '' : x.rip}" placeholder="0"><span class="unit">rip</span></label>
          <button data-act="step" data-id="${x.id}" data-f="rip" data-d="1" aria-label="più">+</button></div>
      </div><button class="check" data-act="confirm" data-id="${x.id}" aria-label="conferma">
        <svg viewBox="0 0 24 24" width="26" height="26"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    </div>`).join('');
  return `<div class="last">${uv ? `<div class="sub">Ultima volta · ${fmtDate(uv.allenamento.inizio)}</div><div class="last-sets">${riassunto(uv.sets)}</div>
      ${uv.svolto.nota ? `<div class="sub">${esc(uv.svolto.nota)}</div>` : ''}` : '<div class="sub">Prima volta per questo esercizio</div>'}</div>
    ${sets}
    ${grp(rowBtn('Aggiungi serie', 'addSet', `data-id="${sv.id}"`))}
    <h2>Nota</h2>
    <textarea data-input="notaEs" data-id="${sv.id}" placeholder="Nota sull'esercizio">${esc(sv.nota)}</textarea>
    <button class="btn primary" style="margin-top:24px" data-act="back">Fatto</button>`;
};

// --- Storico
SCREENS.history = () => {
  topbar('Storico', { backBtn: false });
  const items = conclusi().map(a => {
    const sv = svoltiDi(a.id);
    const nSerie = sv.reduce((t, s) => t + confermate(s.id).length, 0);
    return `<button class="list-item" data-act="go" data-s="workoutDetail" data-id="${a.id}">
      <div class="grow"><div class="title">${esc(nomeGruppi(a.gruppiIds))}</div>
      <div class="sub">${fmtDateLong(a.inizio)} · ${plur(sv.length, 'esercizio', 'esercizi')} · ${nSerie} serie</div></div>${CHEV}</button>`;
  }).join('');
  return `${grp(`<button class="list-item" data-act="go" data-s="exercisePicker"><div class="grow title">Andamento per esercizio</div>${CHEV}</button>`)}
    <h2>Allenamenti</h2>${grp(items) || '<div class="empty">Nessun allenamento concluso.</div>'}`;
};

SCREENS.workoutDetail = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a || a.stato !== 'concluso') return null;
  topbar(nomeGruppi(a.gruppiIds));
  const durata = a.fine ? Math.round((new Date(a.fine) - new Date(a.inizio)) / 60000) : null;
  const blocchi = svoltiDi(a.id).map(sv => {
    const es = S.esercizi.get(sv.esercizioId), sets = confermate(sv.id), st = statsSerie(sets);
    return `<button class="list-item" data-act="go" data-s="exerciseHistory" data-id="${sv.esercizioId}">
      <div class="grow"><div class="title">${esc(es?.nome || 'Esercizio eliminato')}</div>
      <div class="detail-sets">${riassunto(sets)}</div>
      <div class="sub">Max ${fmtNum(st.max, 2)} kg · Vol. ${fmtNum(st.volume, 0)} kg · 1RM ${fmtNum(st.e1rm)} kg</div>
      ${sv.nota ? `<div class="sub note">${esc(sv.nota)}</div>` : ''}</div>${CHEV}</button>`;
  }).join('');
  return `<div class="caption">${fmtDateLong(a.inizio)} · ${fmtTime(a.inizio)}${durata != null ? ` · ${durata} min` : ''}</div>
    ${a.nota ? `<div class="group"><div class="note-block">${esc(a.nota)}</div></div>` : ''}${grp(blocchi)}
    ${grp(rowBtn('Modifica', 'editWorkout', `data-id="${a.id}"`) + rowBtn('Elimina allenamento', 'deleteWorkout', `data-id="${a.id}"`, 'danger'))}`;
};

SCREENS.exercisePicker = () => {
  topbar('Andamento');
  const tutti = [...gruppiOrdinati(), ...gruppiOrdinati(true)];
  return tutti.map(g => {
    const es = [...eserciziDi(g.id), ...eserciziDi(g.id, true)];
    if (!es.length) return '';
    return `<h2>${esc(g.nome)}</h2>` + grp(es.map(e => {
      const n = sessioniEsercizio(e.id).length;
      return `<button class="list-item" data-act="go" data-s="exerciseHistory" data-id="${e.id}">
        <div class="grow title">${esc(e.nome)}${e.archiviato ? ' <span class="sub">· archiviato</span>' : ''}</div>
        <span class="value">${n}</span>${CHEV}</button>`;
    }).join(''));
  }).join('') || '<div class="empty">Nessun esercizio.</div>';
};

SCREENS.exerciseHistory = ({ id }) => {
  const es = S.esercizi.get(id); if (!es) return null;
  topbar(es.nome);
  const sess = sessioniEsercizio(id);
  if (!sess.length) return '<div class="empty">Nessuna sessione registrata per questo esercizio.</div>';
  const rows = sess.map(x => ({ x, st: statsSerie(x.sets) }));
  const bestMax = Math.max(...rows.map(r => r.st.max));
  const e1 = rows.map(r => r.st.e1rm).filter(v => v != null);
  const bestE1 = e1.length ? Math.max(...e1) : null;
  return `<div class="stat"><div><span class="sub">Carico max</span><b>${fmtNum(bestMax, 2)}<small> kg</small></b></div>
      <div><span class="sub">1RM stimato</span><b>${fmtNum(bestE1)}<small> kg</small></b></div>
      <div><span class="sub">Sessioni</span><b>${sess.length}</b></div></div>
    <div class="group tablewrap"><table><thead><tr><th>Data</th><th>Max</th><th>Volume</th><th>1RM</th></tr></thead><tbody>
      ${rows.map(({ x, st }) => `<tr><td>${fmtDate(x.allenamento.inizio)}<div class="sub">${riassunto(x.sets)}</div></td>
        <td>${fmtNum(st.max, 2)}</td><td>${fmtNum(st.volume, 0)}</td><td>${fmtNum(st.e1rm)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="footnote">Valori in kg. Volume = Σ kg × ripetizioni. 1RM stimato con la formula di Epley, solo serie fino a 10 ripetizioni.</div>`;
};

// --- Libreria esercizi
SCREENS.groups = () => {
  topbar('Esercizi', { backBtn: false });
  const attivi = gruppiOrdinati(), arch = gruppiOrdinati(true);
  const riga = (g, i, n, archiviato) => `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="group" data-id="${g.id}">
        <div class="title">${esc(g.nome)}</div><div class="sub">${plur(eserciziDi(g.id).length, 'esercizio', 'esercizi')}</div></button>
      ${archiviato ? `<button class="iconbtn" data-act="unarchiveGroup" data-id="${g.id}" aria-label="Ripristina">↩︎</button>`
        : `<button class="iconbtn" data-act="moveGroup" data-id="${g.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
           <button class="iconbtn" data-act="moveGroup" data-id="${g.id}" data-d="1" ${i === n - 1 ? 'disabled' : ''} aria-label="Giù">↓</button>`}</div>`;
  const ub = S.meta.ultimoBackup;
  return `<h2>Gruppi</h2>${grp(attivi.map((g, i) => riga(g, i, attivi.length, false)).join('') + rowBtn('Nuovo gruppo', 'addGroup'))}
    ${arch.length ? `<h2>Archiviati</h2>${grp(arch.map(g => riga(g, 0, 0, true)).join(''))}` : ''}
    <h2>Dati</h2>
    ${grp(rowBtn('Backup completo', 'backup') + rowBtn('Ripristina da backup', 'restore') + rowBtn('Esporta CSV per Excel', 'exportCSV'))}
    <div class="footnote">I dati sono salvati solo su questo iPhone. Ultimo backup: ${ub ? fmtDateLong(ub) : 'mai'}.<br>Palestra 1.0</div>`;
};

SCREENS.group = ({ id }) => {
  const g = S.gruppi.get(id); if (!g) return null;
  topbar(g.nome);
  const attivi = eserciziDi(id), arch = eserciziDi(id, true);
  const items = attivi.map((e, i) => `<div class="list-item">
      <button class="grow link-area title" data-act="go" data-s="exMenu" data-id="${e.id}">${esc(e.nome)}</button>
      <button class="iconbtn" data-act="moveEx" data-id="${e.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
      <button class="iconbtn" data-act="moveEx" data-id="${e.id}" data-d="1" ${i === attivi.length - 1 ? 'disabled' : ''} aria-label="Giù">↓</button></div>`).join('');
  return `<h2>Esercizi</h2>${grp(items + rowBtn('Nuovo esercizio', 'addEx', `data-id="${id}"`))}
    ${arch.length ? `<h2>Archiviati</h2>` + grp(arch.map(e => `<button class="list-item" data-act="go" data-s="exMenu" data-id="${e.id}">
      <div class="grow sub">${esc(e.nome)}</div>${CHEV}</button>`).join('')) : ''}
    <h2>Gruppo</h2>
    ${grp(rowBtn('Rinomina gruppo', 'renameGroup', `data-id="${id}"`) + (g.archiviato
      ? rowBtn('Ripristina gruppo', 'unarchiveGroup', `data-id="${id}"`)
      : rowBtn('Archivia gruppo', 'archiveGroup', `data-id="${id}"`, 'danger')))}
    <div class="footnote">Tocca un esercizio per rinominarlo, spostarlo o archiviarlo.</div>`;
};

SCREENS.exMenu = ({ id }) => {
  const e = S.esercizi.get(id); if (!e) return null;
  topbar(e.nome);
  const usato = [...S.svolti.values()].some(s => s.esercizioId === id);
  const altri = gruppiOrdinati().filter(g => g.id !== e.gruppoId);
  return `${grp(rowBtn('Rinomina', 'renameEx', `data-id="${id}"`) + rowBtn('Andamento', 'go', `data-s="exerciseHistory" data-id="${id}"`))}
    ${altri.length ? `<h2>Sposta in</h2>${grp(altri.map(g => rowBtn(esc(g.nome), 'moveExGroup', `data-id="${id}" data-g="${g.id}"`)).join(''))}` : ''}
    ${grp((e.archiviato ? rowBtn('Ripristina esercizio', 'unarchiveEx', `data-id="${id}"`)
      : rowBtn('Archivia', 'archiveEx', `data-id="${id}"`, 'danger'))
      + (usato ? '' : rowBtn('Elimina definitivamente', 'deleteEx', `data-id="${id}"`, 'danger')))}
    <div class="footnote">Un esercizio archiviato non compare nei nuovi allenamenti; il suo storico resta.</div>`;
};

// ---------- Azioni ----------
async function ensureSvolto(a, esId) {
  let sv = svoltiDi(a.id).find(s => s.esercizioId === esId);
  if (sv) return sv;
  sv = { id: uid(), allenamentoId: a.id, esercizioId: esId, ordine: svoltiDi(a.id).length, nota: '' };
  const ops = [['put', 'svolti', sv]];
  const uv = a.stato === 'in_corso' ? ultimaVolta(esId, a) : null;
  // Precompilazione con i valori dell'ultima volta (da confermare); altrimenti una serie vuota.
  const base = uv ? uv.sets.map(s => ({ kg: s.kg, rip: s.rip })) : [{ kg: null, rip: null }];
  base.forEach((b, i) => ops.push(['put', 'serie', { id: uid(), svoltoId: sv.id, n: i + 1, kg: b.kg, rip: b.rip, confermata: false }]));
  await write(ops);
  return sv;
}

// Rimuove serie non confermate ed esercizi senza serie confermate. Restituisce il numero di serie rimaste.
async function pulisci(aid) {
  const ops = []; let rimaste = 0;
  for (const sv of svoltiDi(aid)) {
    const tutte = serieDi(sv.id), ok = tutte.filter(s => s.confermata);
    tutte.filter(s => !s.confermata).forEach(s => ops.push(['del', 'serie', s.id]));
    if (!ok.length) ops.push(['del', 'svolti', sv.id]);
    else ok.forEach((s, i) => s.n !== i + 1 && ops.push(['put', 'serie', { ...s, n: i + 1 }]));
    rimaste += ok.length;
  }
  if (ops.length) await write(ops);
  return rimaste;
}
async function eliminaAllenamento(aid) {
  const ops = [];
  for (const sv of svoltiDi(aid)) { serieDi(sv.id).forEach(s => ops.push(['del', 'serie', s.id])); ops.push(['del', 'svolti', sv.id]); }
  ops.push(['del', 'allenamenti', aid]);
  await write(ops);
}
async function sposta(store, list, id, d) {
  const i = list.findIndex(x => x.id === id), j = i + d;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await write(list.map((x, k) => ['put', store, { ...x, ordine: k }]));
}
const chiediNome = (msg, def = '') => { const v = prompt(msg, def); return v && v.trim() ? v.trim() : null; };

const ACTIONS = {
  back, tab: d => setTab(d.tab),
  go: d => go(d.s, { id: d.id }),
  toggleSel: d => { const s = NAV.sel || (NAV.sel = []); const i = s.indexOf(d.id); i >= 0 ? s.splice(i, 1) : s.push(d.id); render(); },
  async startWorkout() {
    if (allenamentoInCorso()) return setTab('allenamento');
    const ordine = gruppiOrdinati().map(g => g.id);
    const ids = ordine.filter(id => NAV.sel.includes(id));
    await put('allenamenti', { id: uid(), inizio: new Date().toISOString(), fine: null, gruppiIds: ids, nota: '', stato: 'in_corso' });
    NAV.sel = []; setTab('allenamento');
  },
  async openExercise(d) {
    const cur = NAV.stack[NAV.stack.length - 1], a = S.allenamenti.get(cur.p.id);
    const sv = await ensureSvolto(a, d.es); go('exercise', { sv: sv.id });
  },
  async addToWorkout(d) {
    const a = S.allenamenti.get(d.id); const sv = await ensureSvolto(a, d.es);
    NAV.stack.pop(); go('exercise', { sv: sv.id });
  },
  async step(d) {
    const s = S.serie.get(d.id); const es = S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId);
    const delta = +d.d * (d.f === 'kg' ? (es.passoKg || 2.5) : 1);
    const v = Math.max(0, round((s[d.f] ?? 0) + delta, 2));
    await put('serie', { ...s, [d.f]: d.f === 'rip' ? Math.min(100, v) : Math.min(500, v) });
    render();
  },
  async confirm(d) {
    const s = S.serie.get(d.id);
    if (!s.confermata) {
      if (s.kg == null || s.kg < 0 || s.kg > 500) return toast('Inserisci i kg (0–500)');
      if (!(s.rip >= 1 && s.rip <= 100) || !Number.isInteger(s.rip)) return toast('Ripetizioni da 1 a 100');
    }
    await put('serie', { ...s, confermata: !s.confermata }); render();
  },
  async addSet(d) {
    const sets = serieDi(d.id), last = sets[sets.length - 1];
    await put('serie', { id: uid(), svoltoId: d.id, n: sets.length + 1, kg: last?.kg ?? null, rip: last?.rip ?? null, confermata: false });
    render();
  },
  async delSet(d) {
    const s = S.serie.get(d.id);
    const resto = serieDi(s.svoltoId).filter(x => x.id !== s.id);
    await write([['del', 'serie', s.id], ...resto.map((x, i) => ['put', 'serie', { ...x, n: i + 1 }])]); render();
  },
  async finish(d) {
    const a = S.allenamenti.get(d.id);
    const n = svoltiDi(a.id).reduce((t, sv) => t + confermate(sv.id).length, 0);
    if (!n) { if (confirm('Nessuna serie confermata. Scartare l\'allenamento?')) { await eliminaAllenamento(a.id); setTab('allenamento'); } return; }
    if (!confirm(`Terminare l'allenamento? (${n} serie confermate; quelle non confermate verranno scartate)`)) return;
    await pulisci(a.id);
    await put('allenamenti', { ...S.allenamenti.get(a.id), stato: 'concluso', fine: new Date().toISOString() });
    toast('Allenamento salvato'); setTab('allenamento');
  },
  async discard(d) {
    if (!confirm('Annullare l\'allenamento in corso? Tutti i dati inseriti verranno eliminati.')) return;
    await eliminaAllenamento(d.id); setTab('allenamento');
  },
  async editWorkout(d) { go('workout', { id: d.id }); },
  async finishEdit(d) {
    const n = await pulisci(d.id);
    if (!n) {
      if (confirm('Non ci sono più serie confermate. Eliminare l\'allenamento?')) { await eliminaAllenamento(d.id); return setTab('storico'); }
    }
    back();
  },
  async deleteWorkout(d) {
    if (!confirm('Eliminare definitivamente questo allenamento?')) return;
    await eliminaAllenamento(d.id); back();
  },
  async addGroup() {
    const nome = chiediNome('Nome del gruppo (es. Petto)'); if (!nome) return;
    await put('gruppi', { id: uid(), nome, ordine: gruppiOrdinati().length, archiviato: false }); render();
  },
  async renameGroup(d) { const g = S.gruppi.get(d.id); const nome = chiediNome('Nuovo nome', g.nome); if (nome) { await put('gruppi', { ...g, nome }); render(); } },
  async archiveGroup(d) {
    if (!confirm('Archiviare il gruppo? Non comparirà nei nuovi allenamenti; lo storico resta.')) return;
    await put('gruppi', { ...S.gruppi.get(d.id), archiviato: true }); back();
  },
  async unarchiveGroup(d) { await put('gruppi', { ...S.gruppi.get(d.id), archiviato: false, ordine: gruppiOrdinati().length }); render(); },
  moveGroup: async d => { await sposta('gruppi', gruppiOrdinati(), d.id, +d.d); render(); },
  async addEx(d) {
    const nome = chiediNome('Nome dell\'esercizio (es. Panca piana)'); if (!nome) return;
    await put('esercizi', { id: uid(), gruppoId: d.id, nome, ordine: eserciziDi(d.id).length, passoKg: 2.5, archiviato: false }); render();
  },
  async renameEx(d) { const e = S.esercizi.get(d.id); const nome = chiediNome('Nuovo nome', e.nome); if (nome) { await put('esercizi', { ...e, nome }); render(); } },
  moveEx: async d => { const e = S.esercizi.get(d.id); await sposta('esercizi', eserciziDi(e.gruppoId), d.id, +d.d); render(); },
  async moveExGroup(d) { const e = S.esercizi.get(d.id); await put('esercizi', { ...e, gruppoId: d.g, ordine: eserciziDi(d.g).length }); toast('Esercizio spostato'); back(); },
  async archiveEx(d) { await put('esercizi', { ...S.esercizi.get(d.id), archiviato: true }); back(); },
  async unarchiveEx(d) { const e = S.esercizi.get(d.id); await put('esercizi', { ...e, archiviato: false, ordine: eserciziDi(e.gruppoId).length }); back(); },
  async deleteEx(d) { if (confirm('Eliminare definitivamente l\'esercizio?')) { await del('esercizi', d.id); back(); } },
  backup: () => faiBackup(),
  restore: () => $('#restoreInput').click(),
  exportCSV: () => salvaFile(`palestra_${oggi()}.csv`, buildCSV(), 'text/csv'),
};

// ---------- Export, backup, ripristino ----------
const oggi = () => new Date().toISOString().slice(0, 10);
function buildCSV() {
  const q = v => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const n = (v, d = 2) => v == null ? '' : String(round(v, d)).replace('.', ',');
  const righe = [['Data', 'Ora', 'Gruppi allenamento', 'Gruppo esercizio', 'Esercizio', 'Serie', 'Kg', 'Ripetizioni',
    'Volume serie (kg)', '1RM stimato (kg)', 'Nota esercizio', 'Nota allenamento', 'ID allenamento']];
  for (const a of [...conclusi()].reverse()) {
    const d = new Date(a.inizio);
    const data = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    for (const sv of svoltiDi(a.id)) {
      const es = S.esercizi.get(sv.esercizioId);
      for (const s of confermate(sv.id)) {
        righe.push([data, fmtTime(a.inizio), nomeGruppi(a.gruppiIds), S.gruppi.get(es?.gruppoId)?.nome || '', es?.nome || '', s.n,
          n(s.kg), s.rip, n(s.kg * s.rip), n(e1rm(s.kg, s.rip), 1), sv.nota, a.nota, a.id]);
      }
    }
  }
  return '\uFEFF' + righe.map(r => r.map(q).join(';')).join('\r\n'); // BOM + ';' per Excel in italiano
}
function buildBackup() {
  const dati = {}; STORES.forEach(s => (dati[s] = [...S[s].values()]));
  return JSON.stringify({ app: 'palestra', versione: 1, esportato: new Date().toISOString(), dati });
}
async function salvaFile(nome, contenuto, mime) {
  const file = new File([contenuto], nome, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file), link = document.createElement('a');
  link.href = url; link.download = nome; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
async function faiBackup() {
  if (await salvaFile(`palestra_backup_${oggi()}.json`, buildBackup(), 'application/json')) {
    await setMeta('ultimoBackup', new Date().toISOString()); toast('Backup creato'); render();
  }
}
async function ripristina(testo) {
  let b;
  try { b = JSON.parse(testo); } catch (e) { return toast('File non valido'); }
  if (b?.app !== 'palestra' || !b.dati || !STORES.every(s => Array.isArray(b.dati[s]))) return toast('Non è un backup di Palestra');
  const nAll = b.dati.allenamenti.length;
  if (!confirm(`Ripristinare il backup del ${fmtDateLong(b.esportato)} (${nAll} allenamenti)? I dati attuali verranno sostituiti.`)) return;
  const ops = STORES.map(s => ['clear', s, null]);
  STORES.forEach(s => b.dati[s].forEach(o => ops.push(['put', s, o])));
  await write(ops);
  toast('Backup ripristinato'); NAV.sel = []; setTab('esercizi');
}

// ---------- Eventi ----------
document.addEventListener('click', e => {
  const tabBtn = e.target.closest('#tabbar button');
  if (tabBtn) return setTab(tabBtn.dataset.tab);
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) Promise.resolve(fn(el.dataset)).catch(err => { console.error(err); toast(err.message); });
});
// Campi di testo: salvataggio immediato a ogni modifica.
document.addEventListener('input', e => {
  const el = e.target, d = el.dataset;
  if (d.input === 'notaAll') put('allenamenti', { ...S.allenamenti.get(d.id), nota: el.value });
  else if (d.input === 'notaEs') put('svolti', { ...S.svolti.get(d.id), nota: el.value });
  else if (d.input === 'kg' || d.input === 'rip') {
    const s = S.serie.get(d.id); let v = parseNum(el.value);
    if (v != null) v = d.input === 'rip' ? Math.round(v) : round(v, 2);
    // Su una serie confermata un valore vuoto/non valido (es. mentre si riscrive) non sovrascrive il dato salvato.
    if (s.confermata && (v == null || v > (d.input === 'rip' ? 100 : 500) || (d.input === 'rip' && v < 1))) return;
    put('serie', { ...s, [d.input]: v });
  }
});
// Uscendo dal campo, si mostra il valore effettivamente salvato.
document.addEventListener('change', e => {
  const el = e.target; if (!el.matches('.stepper input')) return;
  const v = S.serie.get(el.dataset.id)?.[el.dataset.input];
  el.value = v == null ? '' : (el.dataset.input === 'kg' ? fmtNum(v, 2) : v);
});
document.addEventListener('focusin', e => { if (e.target.matches('.stepper input')) setTimeout(() => e.target.select(), 0); });
$('#restoreInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f) await ripristina(await f.text());
});

// ---------- Avvio ----------
(async function init() {
  try {
    S.db = await openDB(); await loadAll();
  } catch (err) {
    $('#view').innerHTML = `<div class="empty">Impossibile aprire il database locale.<br>${esc(err?.message)}</div>`; return;
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  try { const n = JSON.parse(localStorage.getItem('nav')); if (n?.tab && Array.isArray(n.stack)) Object.assign(NAV, n); } catch (e) { /* ignora */ }
  // Se c'è un allenamento in corso e si è sulla scheda Allenamento, la radice deve essere quell'allenamento.
  if (NAV.tab === 'allenamento' && NAV.stack[0]?.s === 'start' && allenamentoInCorso()) NAV.stack = [rootFor('allenamento')];
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();

window.__palestra = { S, buildCSV, buildBackup, ripristina, statsSerie, e1rm, ultimaVolta }; // per i test
