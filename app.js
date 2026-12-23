'use strict';
/* Palestra – registro allenamenti (PWA offline). Tutti i dati restano sul dispositivo (IndexedDB). */
const APP_VERSION = '2.8';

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
const DAY = 864e5;
const adesso = () => new Date().toISOString();
const midnight = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const dayKey = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const giorniFa = iso => {
  if (!iso) return 'mai';
  const g = Math.round((midnight(Date.now()) - midnight(iso)) / DAY);
  return g <= 0 ? 'oggi' : g === 1 ? 'ieri' : `${g} giorni fa`;
};

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- Database (IndexedDB) ----------
const STORES = ['gruppi', 'esercizi', 'schede', 'allenamenti', 'svolti', 'serie'];
const S = { db: null, meta: {} };
STORES.forEach(s => (S[s] = new Map()));
let VER = 0; // cresce a ogni modifica: invalida gli indici

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('palestra', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      STORES.forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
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
  VER++;
}
// Scrittura immediata: memoria + database. Ogni modifica è salvata subito.
function write(ops) {
  if (!ops.length) return Promise.resolve();
  return new Promise((res, rej) => {
    const names = [...new Set(ops.map(o => o[1]))];
    const tx = S.db.transaction(names, 'readwrite');
    for (const [op, store, val] of ops) {
      if (op === 'put') { tx.objectStore(store).put(val); if (store !== 'meta') S[store].set(val.id, val); else S.meta[val.key] = val.value; }
      else if (op === 'del') { tx.objectStore(store).delete(val); S[store].delete(val); }
      else if (op === 'clear') { tx.objectStore(store).clear(); if (store === 'meta') S.meta = {}; else S[store].clear(); }
    }
    VER++;
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => { toast('Errore di salvataggio'); rej(tx.error); };
  });
}
const put = (store, val) => write([['put', store, val]]);
const setMeta = (key, value) => write([['put', 'meta', { key, value }]]);

// Eliminazione con possibilità di annullare per 5 secondi.
async function eliminaConAnnulla(msg, delOps) {
  const backup = delOps.map(([, store, id]) => [store, S[store].get(id)]).filter(([, o]) => o);
  await write(delOps);
  const bar = $('#undo');
  bar.innerHTML = `<span>${esc(msg)}</span><button id="undoBtn">Annulla</button>`;
  bar.hidden = false;
  clearTimeout(eliminaConAnnulla._t);
  eliminaConAnnulla._t = setTimeout(() => (bar.hidden = true), 5000);
  $('#undoBtn').onclick = async () => {
    bar.hidden = true; clearTimeout(eliminaConAnnulla._t);
    await write(backup.map(([store, o]) => ['put', store, o]));
    render();
  };
}

// ---------- Indici (ricalcolati solo dopo una modifica) ----------
let IDX = null;
function idx() {
  if (IDX && IDX.v === VER) return IDX;
  const svByAll = new Map(), serieBySv = new Map(), sessByEs = new Map();
  for (const sv of S.svolti.values()) { if (!svByAll.has(sv.allenamentoId)) svByAll.set(sv.allenamentoId, []); svByAll.get(sv.allenamentoId).push(sv); }
  for (const l of svByAll.values()) l.sort((a, b) => a.ordine - b.ordine);
  for (const s of S.serie.values()) { if (!serieBySv.has(s.svoltoId)) serieBySv.set(s.svoltoId, []); serieBySv.get(s.svoltoId).push(s); }
  for (const l of serieBySv.values()) l.sort((a, b) => a.n - b.n);
  const conclusi = [...S.allenamenti.values()].filter(a => a.stato === 'concluso').sort((a, b) => b.inizio.localeCompare(a.inizio));
  for (const a of conclusi) for (const sv of svByAll.get(a.id) || []) {
    const sets = (serieBySv.get(sv.id) || []).filter(x => x.confermata);
    if (!sets.length) continue;
    if (!sessByEs.has(sv.esercizioId)) sessByEs.set(sv.esercizioId, []);
    sessByEs.get(sv.esercizioId).push({ allenamento: a, svolto: sv, sets });
  }
  IDX = { v: VER, svByAll, serieBySv, sessByEs, conclusi };
  return IDX;
}

// ---------- Query e calcoli ----------
const TIPI = { bilanciere: 'Bilanciere', manubri: 'Manubri', macchina: 'Macchina', corpo: 'Corpo libero', altro: 'Altro' };
const PASSO_DEF = { bilanciere: 2.5, manubri: 2, macchina: 5, corpo: 2.5, altro: 2.5 };
const gruppiOrdinati = (archiviati = false) => [...S.gruppi.values()].filter(g => !!g.archiviato === archiviati).sort(byOrder);
const eserciziDi = (gid, archiviati = false) => [...S.esercizi.values()].filter(e => e.gruppoId === gid && !!e.archiviato === archiviati).sort(byOrder);
const schedeOrdinate = (archiviate = false) => [...S.schede.values()].filter(s => !s.blocco && !!s.archiviata === archiviate).sort(byOrder);
const bloccoIniziale = () => [...S.schede.values()].find(s => s.blocco);
const bloccoAttivo = () => { const b = bloccoIniziale(); return b && S.meta.bloccoAttivo !== false && b.voci.some(v => S.esercizi.has(v.esercizioId)) ? b : null; };
const allenamentoInCorso = () => [...S.allenamenti.values()].find(a => a.stato === 'in_corso');
const conclusi = () => idx().conclusi;
const svoltiDi = aid => idx().svByAll.get(aid) || [];
const serieDi = sid => idx().serieBySv.get(sid) || [];
const confermate = sid => serieDi(sid).filter(x => x.confermata);
const lavoro = sets => sets.filter(s => s.tipo !== 'risc');
const sessioniEsercizio = esId => idx().sessByEs.get(esId) || [];

// Carico effettivo: a corpo libero = peso corporeo (salvato nell'allenamento) + zavorra.
function kgEff(kg, es, a) {
  if (kg == null) return null;
  return es?.tipo === 'corpo' ? (a?.pesoCorporeo ?? 0) + kg : kg;
}
// Massimale stimato (Epley): solo serie con 1–10 ripetizioni; con 1 ripetizione vale il carico.
function e1rm(kg, rip) {
  if (!(rip >= 1) || rip > 10 || kg == null || kg <= 0) return null;
  return rip === 1 ? kg : kg * (1 + rip / 30);
}
// Statistiche sulle sole serie di lavoro confermate.
function statsSerie(sets, es, a) {
  const w = lavoro(sets);
  if (!w.length) return { max: null, volume: 0, e1rm: null };
  const eff = w.map(s => ({ kg: kgEff(s.kg, es, a), rip: s.rip }));
  const effDrop = w.flatMap(s => (s.drop || []).map(d => ({ kg: kgEff(d.kg, es, a), rip: d.rip || 0 })));
  const stime = eff.map(s => e1rm(s.kg, s.rip)).filter(v => v != null);
  return {
    max: Math.max(...eff.map(s => s.kg)),
    volume: [...eff, ...effDrop].reduce((t, s) => t + Math.max(0, s.kg) * s.rip, 0),
    e1rm: stime.length ? Math.max(...stime) : null,
  };
}
// "Ultima volta": ultimo allenamento concluso, precedente a quello indicato, con serie confermate.
function ultimaVolta(esId, rif) {
  return sessioniEsercizio(esId).find(s => s.allenamento.id !== rif?.id && (!rif || s.allenamento.inizio < rif.inizio)) || null;
}
// Record: serie di lavoro che superano il miglior carico o 1RM stimato precedente (servono sessioni precedenti).
function recordDi(sv) {
  const a = S.allenamenti.get(sv.allenamentoId), es = S.esercizi.get(sv.esercizioId);
  const prev = sessioniEsercizio(sv.esercizioId).filter(x => x.allenamento.inizio < a.inizio && x.allenamento.id !== a.id);
  const out = new Set();
  if (!prev.length) return out;
  let maxKg = -Infinity, maxE1 = -Infinity;
  for (const p of prev) for (const s of lavoro(p.sets)) {
    const k = kgEff(s.kg, es, p.allenamento); maxKg = Math.max(maxKg, k);
    const e = e1rm(k, s.rip); if (e != null) maxE1 = Math.max(maxE1, e);
  }
  for (const s of lavoro(confermate(sv.id))) {
    const k = kgEff(s.kg, es, a), e = e1rm(k, s.rip);
    if (k > maxKg || (e != null && e > maxE1 + 1e-9)) out.add(s.id);
    maxKg = Math.max(maxKg, k); if (e != null) maxE1 = Math.max(maxE1, e);
  }
  return out;
}
// Drop set: i segmenti successivi al primo sono in s.drop = [{kg, rip}, …]
const fmtDrop = s => (s.drop || []).map(d => ` › ${fmtNum(d.kg, 2)}×${d.rip ?? '–'}`).join('');
const riassunto = (sets, conRisc = false) => (conRisc ? sets : lavoro(sets))
  .map(s => `${s.tipo === 'risc' ? 'R ' : ''}${fmtNum(s.kg, 2)}×${s.rip}${fmtDrop(s)}`).join(' · ');
const nomeGruppi = ids => ids.map(id => S.gruppi.get(id)?.nome).filter(Boolean).join(' + ') || 'Allenamento';
const nomeAllenamento = a => (a.schedaId && S.schede.get(a.schedaId)?.nome) || nomeGruppi(a.gruppiIds || []);
const voceScheda = (a, esId) => (a.bloccoId && S.schede.get(a.bloccoId)?.voci.find(v => v.esercizioId === esId))
  || (a.schedaId ? S.schede.get(a.schedaId)?.voci.find(v => v.esercizioId === esId) : null) || null;
const obiettivo = v => v ? `${v.serie} × ${v.ripMin === v.ripMax ? v.ripMin : `${v.ripMin}-${v.ripMax}`}` : '';

// Superserie: esercizi consecutivi con lo stesso codice "ss" → etichette A1, A2, B1…
function etichetteSuperserie(svolti) {
  const out = new Map(); let lettera = 0, i = 0;
  while (i < svolti.length) {
    let j = i; while (svolti[i].ss && j + 1 < svolti.length && svolti[j + 1].ss === svolti[i].ss) j++;
    if (j > i) { const L = String.fromCharCode(65 + lettera++); for (let k = i; k <= j; k++) out.set(svolti[k].id, L + (k - i + 1)); }
    i = j + 1;
  }
  return out;
}

// ---------- Migrazione dati versione 1 → 2 ----------
function serveMigrazione() {
  return [...S.esercizi.values()].some(e => !e.tipo) || [...S.serie.values()].some(s => !s.tipo)
    || [...S.allenamenti.values()].some(a => !('schedaId' in a));
}
async function migra() {
  const ops = [];
  for (const e of S.esercizi.values()) if (!e.tipo) ops.push(['put', 'esercizi', { ...e, tipo: 'bilanciere', passoKg: e.passoKg ?? 2.5 }]);
  for (const s of S.serie.values()) if (!s.tipo) ops.push(['put', 'serie', { ...s, tipo: 'lavoro' }]);
  for (const a of S.allenamenti.values()) if (!('schedaId' in a)) ops.push(['put', 'allenamenti', { ...a, schedaId: null, pesoCorporeo: a.pesoCorporeo ?? null }]);
  for (const sv of S.svolti.values()) if (!('ss' in sv)) ops.push(['put', 'svolti', { ...sv, ss: null }]);
  await write(ops);
}

// ---------- Navigazione ----------
const TABS = ['oggi', 'storico', 'progressi', 'impostazioni'];
const NAV = { tab: 'oggi', stack: [] };
function rootFor(tab) {
  if (tab === 'oggi') { const a = allenamentoInCorso(); return a ? { s: 'workout', p: { id: a.id } } : { s: 'oggi', p: {} }; }
  return { storico: { s: 'history', p: {} }, progressi: { s: 'progressi', p: {} }, impostazioni: { s: 'impostazioni', p: {} } }[tab];
}
function saveNav() { try { localStorage.setItem('nav', JSON.stringify({ tab: NAV.tab, stack: NAV.stack })); } catch (e) { /* ignora */ } }
function setTab(tab) { NAV.tab = tab; NAV.stack = [rootFor(tab)]; NAV.riordina = false; render(); window.scrollTo(0, 0); }
function go(s, p = {}) { NAV.stack.push({ s, p }); render(); window.scrollTo(0, 0); }
function back() { if (NAV.stack.length > 1) NAV.stack.pop(); else NAV.stack = [rootFor(NAV.tab)]; render(); }

function topbar(title, { backBtn = NAV.stack.length > 1, right = '' } = {}) {
  const tb = $('#topbar'); tb.className = backBtn ? 'inline' : 'large';
  tb.innerHTML = backBtn
    ? `<button class="back" data-act="back"><svg viewBox="0 0 12 20" width="12" height="20"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Indietro</button><h1>${esc(title)}</h1><span class="spacer">${right}</span>`
    : `<h1>${esc(title)}</h1>`;
}

function render() {
  if (NAV.migrazione) { $('#tabbar').hidden = true; $('#view').innerHTML = SCREENS.migrazione(); return; }
  $('#tabbar').hidden = false;
  document.body.classList.toggle('mano-sx', S.meta.mano === 'sinistra');
  document.body.classList.toggle('big', S.meta.dim === 'grande');
  if (!TABS.includes(NAV.tab)) NAV.tab = 'oggi';
  if (!NAV.stack.length) NAV.stack = [rootFor(NAV.tab)];
  const cur = NAV.stack[NAV.stack.length - 1];
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === NAV.tab));
  const fn = SCREENS[cur.s];
  const html = fn ? fn(cur.p) : null;
  if (html == null) { NAV.stack = [rootFor(NAV.tab)]; return render(); } // riferimento non più valido
  $('#view').innerHTML = html;
  saveNav();
}

// ---------- Componenti ----------
const SCREENS = {};
const grp = (html, cls = '') => html ? `<div class="group ${cls}">${html}</div>` : '';
const CHEV = '<svg class="chev" viewBox="0 0 8 14" width="8" height="14"><path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const rowBtn = (label, act, attrs = '', cls = '') => `<button class="row-btn ${cls}" data-act="${act}" ${attrs}>${label}</button>`;
const navRow = (title, sub, s, id = '', value = '') => `<button class="list-item" data-act="go" data-s="${s}" data-id="${id}">
  <div class="grow"><div class="title">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${value !== '' ? `<span class="value">${value}</span>` : ''}${CHEV}</button>`;

function bannerBackup() {
  if (!conclusi().length) return '';
  const last = S.meta.ultimoBackup;
  const giorni = last ? Math.floor((Date.now() - new Date(last)) / DAY) : null;
  if (giorni != null && giorni <= 14) return '';
  return `<div class="banner"><div class="banner-title">${last ? `Ultimo backup ${giorni} giorni fa` : 'Nessun backup'}</div>
    <div class="sub">I dati sono solo su questo iPhone. Salvane una copia su iCloud Drive.</div>
    <button class="link" data-act="backup">Fai il backup ora</button></div>`;
}

// ---------- Migrazione ----------
SCREENS.migrazione = () => {
  topbar('Aggiornamento', { backBtn: false });
  return `<div class="group"><div class="note-block">
      <b>Nuova versione ${APP_VERSION}</b><br><br>
      I tuoi dati vanno convertiti alla nuova struttura (schede, tipi di esercizio, serie di riscaldamento).
      Nessun allenamento viene perso: gli esercizi diventano di tipo "Bilanciere" (modificabile) e le serie "di lavoro".<br><br>
      Prima di procedere ti consiglio un backup.</div></div>
    <button class="btn plain" data-act="backup">Fai prima il backup</button>
    <button class="btn primary" data-act="eseguiMigrazione">Aggiorna i dati</button>`;
};

// ---------- Oggi ----------
function inizioSettimana() { const d = midnight(Date.now()); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; }
SCREENS.oggi = () => {
  topbar('Oggi', { backBtn: false });
  if (!gruppiOrdinati().length && !schedeOrdinate().length) return `<div class="empty">Non hai ancora creato esercizi.
    <button class="btn primary" data-act="go" data-s="groups">Crea il catalogo esercizi</button>
    <button class="btn plain" data-act="catalogoPredefinito">Usa il catalogo predefinito</button></div>`;
  const lun = inizioSettimana();
  const sett = conclusi().filter(a => new Date(a.inizio) >= lun);
  const serieSett = sett.reduce((t, a) => t + svoltiDi(a.id).reduce((u, sv) => u + lavoro(confermate(sv.id)).length, 0), 0);
  const fatti = new Set(sett.map(a => (new Date(a.inizio).getDay() + 6) % 7));
  const oggi = (new Date().getDay() + 6) % 7;
  const giorni = ['L', 'M', 'M', 'G', 'V', 'S', 'D'].map((l, i) =>
    `<div class="wd ${fatti.has(i) ? 'done' : ''} ${i === oggi ? 'today' : ''}"><span>${l}</span><i></i></div>`).join('');
  const schede = schedeOrdinate().map(s => {
    const last = conclusi().find(a => a.schedaId === s.id);
    const nomi = s.voci.map(v => S.esercizi.get(v.esercizioId)?.nome).filter(Boolean);
    return `<button class="scard" data-act="startScheda" data-id="${s.id}">
      <div class="grow"><div class="title">${esc(s.nome)}</div>
        <div class="sub">${plur(s.voci.length, 'esercizio', 'esercizi')} · ${giorniFa(last?.inizio)}</div>
        ${nomi.length ? `<div class="preview">${esc(nomi.join(' · '))}</div>` : ''}</div>
      <span class="play" aria-label="Inizia"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></span></button>`;
  }).join('');
  const b = bloccoAttivo();
  return `${bannerBackup()}
    <div class="week"><div class="week-head"><b>${plur(sett.length, 'allenamento', 'allenamenti')}</b><span>${plur(serieSett, 'serie', 'serie')} di lavoro questa settimana</span></div>
      <div class="week-days">${giorni}</div></div>
    <h2>Schede</h2>${schede ? `<div class="scards">${schede}</div>` : `<div class="group">${rowBtn('Crea la prima scheda', 'go', 'data-s="schede"')}</div>`}
    ${b ? `<div class="footnote">Ogni allenamento inizia con: ${b.voci.map(v => esc(S.esercizi.get(v.esercizioId)?.nome || '')).filter(Boolean).join(' + ')}</div>` : ''}`;
};

// ---------- Allenamento ----------
// Valori di partenza: gli stessi kg e ripetizioni dell'ultima volta che hai fatto l'esercizio, serie per serie
// (riscaldamento compreso). Se la scheda prevede più serie, l'ultima viene ripetuta. Mai fatto: serie vuote.
function precompila(esId, a, voce) {
  const uv = a.stato === 'in_corso' ? ultimaVolta(esId, a) : null;
  if (!uv) return Array.from({ length: voce?.serie || 1 }, () => ({ kg: null, rip: null, tipo: 'lavoro' }));
  const risc = uv.sets.filter(s => s.tipo === 'risc').map(s => ({ kg: s.kg, rip: s.rip, tipo: 'risc' }));
  const lav = lavoro(uv.sets).map(s => ({ kg: s.kg, rip: s.rip, tipo: 'lavoro', ...(s.drop?.length ? { drop: s.drop.map(d => ({ ...d })) } : {}) }));
  while (voce?.serie && lav.length && lav.length < voce.serie) { const u = lav[lav.length - 1]; lav.push({ ...u, ...(u.drop ? { drop: u.drop.map(d => ({ ...d })) } : {}) }); }
  return [...risc, ...lav];
}
function opsNuovoSvolto(a, esId, ordine) {
  const sv = { id: uid(), allenamentoId: a.id, esercizioId: esId, ordine, nota: '', ss: null };
  const ops = [['put', 'svolti', sv]];
  precompila(esId, a, voceScheda(a, esId)).forEach((b, i) =>
    ops.push(['put', 'serie', { id: uid(), svoltoId: sv.id, n: i + 1, kg: b.kg, rip: b.rip, tipo: b.tipo, ...(b.drop ? { drop: b.drop } : {}), confermata: false }]));
  return { sv, ops };
}
async function avviaAllenamento({ schedaId = null, gruppiIds = [] }) {
  if (allenamentoInCorso()) return setTab('oggi');
  let esIds;
  if (schedaId) {
    esIds = S.schede.get(schedaId).voci.map(v => v.esercizioId).filter(id => S.esercizi.has(id));
    gruppiIds = [...new Set(esIds.map(id => S.esercizi.get(id).gruppoId))];
  } else esIds = gruppiIds.flatMap(g => eserciziDi(g).map(e => e.id));
  // Blocco iniziale: in testa a ogni allenamento, collegato in superserie, senza duplicati.
  const b = bloccoAttivo();
  const bIds = b ? b.voci.map(v => v.esercizioId).filter(id => S.esercizi.has(id)) : [];
  const a = { id: uid(), inizio: new Date().toISOString(), fine: null, gruppiIds, schedaId, bloccoId: b?.id || null, nota: '', stato: 'in_corso', pesoCorporeo: S.meta.pesoCorporeo ?? null };
  const ops = [['put', 'allenamenti', a]], ss = bIds.length > 1 ? uid() : null;
  [...bIds, ...esIds.filter(id => !bIds.includes(id))].forEach((id, i) => {
    const r = opsNuovoSvolto(a, id, i);
    if (i < bIds.length) r.ops[0][2].ss = ss;
    ops.push(...r.ops);
  });
  await write(ops);
  NAV.sel = []; setTab('oggi');
}

SCREENS.workout = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a) return null;
  const inCorso = a.stato === 'in_corso', rio = !!NAV.riordina;
  topbar(nomeAllenamento(a), { backBtn: !inCorso });
  const svolti = svoltiDi(a.id), lab = etichetteSuperserie(svolti);
  const items = svolti.map((sv, i) => {
    const es = S.esercizi.get(sv.esercizioId); if (!es) return '';
    const n = lavoro(confermate(sv.id)).length;
    const uv = ultimaVolta(es.id, a), v = voceScheda(a, es.id), pr = recordDi(sv).size;
    const ss = lab.get(sv.id) ? `<span class="ss">${lab.get(sv.id)}</span>` : '';
    const sub = [v ? `Obiettivo ${obiettivo(v)}` : '', uv ? `${fmtDate(uv.allenamento.inizio)}: ${riassunto(uv.sets) || riassunto(uv.sets, true)}` : 'Mai fatto'].filter(Boolean).join(' · ');
    if (rio) {
      const linked = sv.ss && svolti[i + 1]?.ss === sv.ss;
      return `<div class="list-item">${ss}<div class="grow"><div class="title">${esc(es.nome)}</div></div>
        <button class="iconbtn" data-act="moveSv" data-id="${sv.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
        <button class="iconbtn" data-act="moveSv" data-id="${sv.id}" data-d="1" ${i === svolti.length - 1 ? 'disabled' : ''} aria-label="Giù">↓</button>
        <button class="iconbtn link-ss ${linked ? 'on' : ''}" data-act="linkSv" data-id="${sv.id}" ${i === svolti.length - 1 ? 'disabled' : ''} aria-label="Superserie con il successivo">⛓︎</button></div>`;
    }
    return `<button class="list-item" data-act="openSv" data-sv="${sv.id}">
      <span class="dot ${n ? 'on' : ''}"></span>${ss}
      <div class="grow"><div class="title">${esc(es.nome)}${pr ? ' <span class="pr">PR</span>' : ''}</div><div class="sub">${sub}</div></div>
      ${n ? `<span class="badge done">${n} serie</span>` : ''}${CHEV}</button>`;
  }).join('');
  const cont = inCorso && !rio ? prossimo(a.id, localStorage.getItem('ultimoSv')) : null;
  const contBtn = cont ? `<button class="btn primary continua" data-act="openSv" data-sv="${cont.sv.id}">Continua · ${esc(S.esercizi.get(cont.sv.esercizioId)?.nome)}, serie ${cont.n}</button>` : '';
  return `<div class="caption">${inCorso ? `Iniziato alle ${fmtTime(a.inizio)}` : `Modifica · ${fmtDateLong(a.inizio)}`}</div>
    ${contBtn}${grp(items) || '<div class="empty">Nessun esercizio.</div>'}
    ${rio ? `<div class="footnote">↑↓ cambia l'ordine · ⛓︎ collega in superserie con l'esercizio successivo.</div>
       <button class="btn primary" data-act="toggleRiordina">Fine riordino</button>`
      : grp(rowBtn('Aggiungi esercizio', 'go', `data-s="addExercise" data-id="${a.id}"`) + (svolti.length > 1 ? rowBtn('Riordina / superserie', 'toggleRiordina') : ''))}
    ${rio ? '' : `<h2>Nota</h2>
    <textarea data-input="notaAll" data-id="${a.id}" placeholder="Nota sull'allenamento">${esc(a.nota)}</textarea>
    ${inCorso
      ? `<button class="btn primary" style="margin-top:24px" data-act="finish" data-id="${a.id}">Termina allenamento</button>
         <button class="btn plain danger" data-act="discard" data-id="${a.id}">Annulla allenamento</button>`
      : `<button class="btn primary" style="margin-top:24px" data-act="finishEdit" data-id="${a.id}">Fine</button>`}`}`;
};

SCREENS.addExercise = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a) return null;
  topbar('Aggiungi esercizio');
  const presenti = svoltiDi(a.id).map(sv => sv.esercizioId);
  const blocchi = gruppiOrdinati().map(g => {
    const es = eserciziDi(g.id).filter(e => !presenti.includes(e.id));
    if (!es.length) return '';
    return `<h2>${esc(g.nome)}</h2>` + grp(es.map(e => `<button class="list-item" data-act="addToWorkout" data-id="${a.id}" data-es="${e.id}">
      <div class="grow title">${esc(e.nome)}</div><span class="plus">+</span></button>`).join(''));
  }).join('');
  return blocchi || '<div class="empty">Tutti gli esercizi sono già nella lista.</div>';
};

// --- Inserimento serie
function valida(s, es) {
  const min = es?.tipo === 'corpo' ? -200 : 0;
  if (s.kg == null || s.kg < min || s.kg > 500) return es?.tipo === 'corpo' ? 'Zavorra da −200 a 500 kg' : 'Inserisci i kg (0–500)';
  if (!(s.rip >= 1 && s.rip <= 100) || !Number.isInteger(s.rip)) return 'Ripetizioni da 1 a 100';
  for (const [i, d] of (s.drop || []).entries()) {
    if (d.kg == null || d.kg < min || d.kg > 500) return `Drop ${i + 1}: inserisci i kg`;
    if (!(d.rip >= 1 && d.rip <= 100) || !Number.isInteger(d.rip)) return `Drop ${i + 1}: inserisci le ripetizioni`;
  }
  return true;
}
SCREENS.exercise = ({ sv: svId }) => {
  const sv = S.svolti.get(svId); if (!sv) return null;
  const es = S.esercizi.get(sv.esercizioId), a = S.allenamenti.get(sv.allenamentoId);
  if (!es || !a) return null;
  topbar(es.nome, { right: `<button class="more top" data-act="toFocus" data-sv="${sv.id}">Focus</button>` });
  const uv = ultimaVolta(es.id, a), v = voceScheda(a, es.id), pr = recordDi(sv);
  const tutte = serieDi(sv.id);
  let nLav = 0;
  const unit = 'kg';
  const sets = tutte.map(x => {
    const risc = x.tipo === 'risc'; if (!risc) nLav++;
    return `
    <div class="set ${x.confermata ? 'confirmed' : ''} ${risc ? 'warmup' : ''}" data-set="${x.id}">
      <div class="set-head"><span class="set-n">${risc ? 'Riscaldamento' : `Serie ${nLav}`}${pr.has(x.id) ? ' <span class="pr">PR</span>' : ''}</span>
        <button class="more" data-act="sheetSet" data-id="${x.id}" aria-label="Altre azioni">•••</button></div>
      <div class="set-body"><div class="steppers">
        <div class="stepper"><button data-act="step" data-id="${x.id}" data-f="kg" data-d="-1" aria-label="meno">−</button>
          <label class="field"><input inputmode="decimal" data-input="kg" data-id="${x.id}" value="${x.kg == null ? '' : fmtNum(x.kg, 2)}" placeholder="0"><span class="unit">${unit}</span></label>
          <button data-act="step" data-id="${x.id}" data-f="kg" data-d="1" aria-label="più">+</button></div>
        <div class="stepper"><button data-act="step" data-id="${x.id}" data-f="rip" data-d="-1" aria-label="meno">−</button>
          <label class="field"><input inputmode="numeric" data-input="rip" data-id="${x.id}" value="${x.rip == null ? '' : x.rip}" placeholder="${v ? v.ripMin : 0}"><span class="unit">rip</span></label>
          <button data-act="step" data-id="${x.id}" data-f="rip" data-d="1" aria-label="più">+</button></div>
      ${x.drop?.length ? `<div class="sub droptxt">Drop${fmtDrop(x)}</div>` : ''}</div><button class="check" data-act="confirm" data-id="${x.id}" aria-label="conferma">
        <svg viewBox="0 0 24 24" width="26" height="26"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    </div>`;
  }).join('');
  const daConf = tutte.filter(x => !x.confermata && valida(x, es) === true).length;
  const info = [];
  if (v) info.push(`Obiettivo <b>${obiettivo(v)}</b>`);
  if (es.tipo === 'manubri') info.push('kg del singolo manubrio');
  if (es.tipo === 'corpo') info.push(a.pesoCorporeo != null ? `peso corporeo ${fmtNum(a.pesoCorporeo)} kg + zavorra` : 'imposta il peso corporeo in Impostazioni');
  return `<div class="last">${uv ? `<div class="sub">Ultima volta · ${fmtDate(uv.allenamento.inizio)}</div><div class="last-sets">${riassunto(uv.sets, true)}</div>
      ${uv.svolto.nota ? `<div class="sub">${esc(uv.svolto.nota)}</div>` : ''}` : '<div class="sub">Prima volta per questo esercizio</div>'}
      ${info.length ? `<div class="sub info">${info.join(' · ')}</div>` : ''}</div>
    ${sets}
    ${daConf ? `<button class="btn tinted" data-act="confirmAll" data-id="${sv.id}">Conferma tutte (${daConf})</button>` : ''}
    ${grp(rowBtn('Aggiungi serie', 'addSet', `data-id="${sv.id}"`))}
    <h2>Nota</h2>
    <textarea data-input="notaEs" data-id="${sv.id}" placeholder="Nota sull'esercizio">${esc(sv.nota)}</textarea>
    <button class="btn primary" style="margin-top:24px" data-act="back">Fatto</button>`;
};

// ---------- Storico ----------
SCREENS.history = () => {
  topbar('Storico', { backBtn: false });
  const items = conclusi().map(a => {
    const sv = svoltiDi(a.id);
    const nSerie = sv.reduce((t, s) => t + lavoro(confermate(s.id)).length, 0);
    const pr = sv.some(s => recordDi(s).size);
    return navRow(`${esc(nomeAllenamento(a))}${pr ? ' <span class="pr">PR</span>' : ''}`,
      `${fmtDateLong(a.inizio)} · ${plur(sv.length, 'esercizio', 'esercizi')} · ${nSerie} serie`, 'workoutDetail', a.id);
  }).join('');
  return items ? `${grp(items)}${grp(rowBtn('Carica dati Apple Watch', 'saluteMenu'))}<div class="footnote">L'app abbina i dati all'allenamento giusto in base all'orario.</div>` : '<div class="empty">Nessun allenamento concluso.</div>';
};

SCREENS.workoutDetail = ({ id }) => {
  const a = S.allenamenti.get(id); if (!a || a.stato !== 'concluso') return null;
  topbar(nomeAllenamento(a));
  const durata = a.fine ? Math.round((new Date(a.fine) - new Date(a.inizio)) / 60000) : null;
  const svolti = svoltiDi(a.id), lab = etichetteSuperserie(svolti);
  const an = analisiSalute(a), ws = an && !an.vuoto ? datiSerieWatch(a, an) : new Map();
  const blocchi = svolti.map(sv => {
    const es = S.esercizi.get(sv.esercizioId), sets = confermate(sv.id), st = statsSerie(sets, es, a), pr = recordDi(sv);
    const righe = sets.map(s => `<span class="${s.tipo === 'risc' ? 'risc' : ''}">${s.tipo === 'risc' ? 'R ' : ''}${fmtNum(s.kg, 2)}×${s.rip}${fmtDrop(s)}${ws.get(s.id)?.picco ? ` <span class="hrs">♥${ws.get(s.id).picco}</span>` : ''}${pr.has(s.id) ? ' <span class="pr">PR</span>' : ''}</span>`).join(' · ');
    const recs = sets.map(s => ws.get(s.id)?.rec).filter((r, i) => r != null && i > 0 && r < 900);
    const recMedio = recs.length ? recs.reduce((x, y) => x + y, 0) / recs.length : null;
    return `<button class="list-item" data-act="go" data-s="exerciseHistory" data-id="${sv.esercizioId}">
      ${lab.get(sv.id) ? `<span class="ss">${lab.get(sv.id)}</span>` : ''}
      <div class="grow"><div class="title">${esc(es?.nome || 'Esercizio eliminato')}</div>
      <div class="detail-sets">${righe}</div>
      <div class="sub">Max ${fmtNum(st.max, 2)} kg · Vol. ${fmtNum(st.volume, 0)} kg · 1RM ${fmtNum(st.e1rm)} kg${recMedio != null ? ` · Recupero ${mmss(recMedio)}` : ''}</div>
      ${sv.nota ? `<div class="sub note">${esc(sv.nota)}</div>` : ''}</div>${CHEV}</button>`;
  }).join('');
  return `<div class="caption">${fmtDateLong(a.inizio)} · ${fmtTime(a.inizio)}${durata != null ? ` · ${durata} min` : ''}${a.pesoCorporeo != null ? ` · PC ${fmtNum(a.pesoCorporeo)} kg` : ''}</div>
    ${a.nota ? `<div class="group"><div class="note-block">${esc(a.nota)}</div></div>` : ''}${grp(blocchi)}
    ${sezioneWatch(a)}<div style="height:18px"></div>
    ${grp(rowBtn('Modifica', 'editWorkout', `data-id="${a.id}"`) + rowBtn('Elimina allenamento', 'deleteWorkout', `data-id="${a.id}"`, 'danger'))}`;
};

// ---------- Progressi ----------
function calendario() {
  const conteggi = new Map();
  for (const a of conclusi()) conteggi.set(dayKey(a.inizio), (conteggi.get(dayKey(a.inizio)) || 0) + 1);
  const start = inizioSettimana(); start.setDate(start.getDate() - 25 * 7);
  const oggiD = midnight(Date.now()); let celle = '', tot = 0;
  for (let i = 0; i < 26 * 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const n = conteggi.get(dayKey(d)) || 0; if (d <= oggiD) tot += n;
    celle += `<i class="${d > oggiD ? 'fut' : n ? 'on' : ''}"></i>`;
  }
  const mese = d => d.toLocaleDateString('it-IT', { month: 'short' });
  return `<div class="group cal-wrap"><div class="cal">${celle}</div>
    <div class="cal-foot"><span>${mese(start)}</span><span>${plur(tot, 'allenamento', 'allenamenti')} in 26 settimane</span><span>${mese(oggiD)}</span></div></div>`;
}
function datiPeriodo(da, a) {
  const out = { n: 0, serie: 0, perGruppo: new Map(), e1: new Map() };
  for (const al of conclusi()) {
    const t = new Date(al.inizio); if (t < da || t >= a) continue;
    out.n++;
    for (const sv of svoltiDi(al.id)) {
      const es = S.esercizi.get(sv.esercizioId), w = lavoro(confermate(sv.id)); if (!es || !w.length) continue;
      out.serie += w.length;
      out.perGruppo.set(es.gruppoId, (out.perGruppo.get(es.gruppoId) || 0) + w.length);
      const e = statsSerie(w, es, al).e1rm;
      if (e != null) out.e1.set(es.id, Math.max(out.e1.get(es.id) || 0, e));
    }
  }
  return out;
}
function confronto() {
  const fine = new Date(midnight(Date.now()).getTime() + DAY), meta = new Date(fine - 28 * DAY), inizio = new Date(fine - 56 * DAY);
  const p0 = datiPeriodo(inizio, meta), p1 = datiPeriodo(meta, fine);
  const delta = (x, y) => {
    if (!x) return '<td></td>';
    const d = (y - x) / x * 100;
    return `<td class="${d > 0.5 ? 'up' : d < -0.5 ? 'down' : ''}">${d > 0 ? '+' : ''}${fmtNum(d, 0)}%</td>`;
  };
  const riga = (nome, x, y, dec = 0) => `<tr><td>${nome}</td><td>${fmtNum(x, dec)}</td><td>${fmtNum(y, dec)}</td>${delta(x, y)}</tr>`;
  let rows = riga('Allenamenti', p0.n, p1.n) + riga('Serie di lavoro', p0.serie, p1.serie);
  const gruppi = [...gruppiOrdinati(), ...gruppiOrdinati(true)].filter(g => p0.perGruppo.has(g.id) || p1.perGruppo.has(g.id));
  if (gruppi.length) rows += `<tr class="sez"><td colspan="4">Serie di lavoro per gruppo</td></tr>` + gruppi.map(g => riga(esc(g.nome), p0.perGruppo.get(g.id) || 0, p1.perGruppo.get(g.id) || 0)).join('');
  const es = [...p1.e1.keys()].filter(id => p0.e1.has(id)).map(id => S.esercizi.get(id)).filter(Boolean).sort((a, b) => a.nome.localeCompare(b.nome));
  if (es.length) rows += `<tr class="sez"><td colspan="4">1RM stimato (kg)</td></tr>` + es.map(e => riga(esc(e.nome), p0.e1.get(e.id), p1.e1.get(e.id), 1)).join('');
  return `<div class="group tablewrap"><table class="cmp"><thead><tr><th></th><th>4 sett. prima</th><th>Ultime 4</th><th>Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="footnote">Ultime 4 settimane (dal ${meta.toLocaleDateString('it-IT')}) contro le 4 precedenti. Solo serie di lavoro.</div>`;
}
SCREENS.progressi = () => {
  topbar('Progressi', { backBtn: false });
  if (!conclusi().length) return '<div class="empty">I progressi compariranno dopo il primo allenamento concluso.</div>';
  const elenco = [...gruppiOrdinati(), ...gruppiOrdinati(true)].map(g => {
    const es = [...eserciziDi(g.id), ...eserciziDi(g.id, true)].filter(e => sessioniEsercizio(e.id).length);
    if (!es.length) return '';
    return `<h2>${esc(g.nome)}</h2>` + grp(es.map(e => navRow(esc(e.nome), '', 'exerciseHistory', e.id, sessioniEsercizio(e.id).length)).join(''));
  }).join('');
  return `<h2>Frequenza</h2>${calendario()}<h2>Confronto</h2>${confronto()}${elenco}`;
};

function grafico(punti) { // punti: [{t: Date, y}] in ordine cronologico
  const W = 340, H = 170, L = 34, R = 8, T = 10, B = 22;
  const ys = punti.map(p => p.y), t0 = +punti[0].t, t1 = +punti[punti.length - 1].t;
  let lo = Math.min(...ys), hi = Math.max(...ys); const pad = Math.max((hi - lo) * 0.15, 2.5); lo -= pad; hi += pad;
  const X = t => L + (t1 === t0 ? (W - L - R) / 2 : ((+t - t0) / (t1 - t0)) * (W - L - R));
  const Y = y => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
  const grid = [lo + pad, (lo + hi) / 2, hi - pad].map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="g"/><text x="${L - 5}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${fmtNum(v, 0)}</text>`).join('');
  const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  let trend = '';
  if (punti.length >= 4) {
    const mm = punti.map((p, i) => { const w = punti.slice(Math.max(0, i - 2), i + 1); return { t: p.t, y: w.reduce((s, q) => s + q.y, 0) / w.length }; });
    trend = `<path class="trend" d="${path(mm)}"/>`;
  }
  const dots = punti.map(p => `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="3.5"/>`).join('');
  const d = t => new Date(t).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafico del massimale stimato">${grid}
    <path class="raw" d="${path(punti)}"/>${trend}${dots}
    <text x="${L}" y="${H - 5}">${d(t0)}</text>${t1 !== t0 ? `<text x="${W - R}" y="${H - 5}" text-anchor="end">${d(t1)}</text>` : ''}</svg>`;
}

SCREENS.exerciseHistory = ({ id }) => {
  const es = S.esercizi.get(id); if (!es) return null;
  topbar(es.nome);
  const sess = sessioniEsercizio(id).filter(x => lavoro(x.sets).length);
  if (!sess.length) return '<div class="empty">Nessuna sessione registrata per questo esercizio.</div>';
  const rows = sess.map(x => ({ x, st: statsSerie(x.sets, es, x.allenamento) }));
  const bestMax = Math.max(...rows.map(r => r.st.max));
  const e1 = rows.map(r => r.st.e1rm).filter(v => v != null);
  const bestE1 = e1.length ? Math.max(...e1) : null;
  const punti = rows.filter(r => r.st.e1rm != null).map(r => ({ t: new Date(r.x.allenamento.inizio), y: r.st.e1rm })).reverse();
  return `<div class="stat"><div><span class="sub">Carico max</span><b>${fmtNum(bestMax, 2)}<small> kg</small></b></div>
      <div><span class="sub">1RM stimato</span><b>${fmtNum(bestE1)}<small> kg</small></b></div>
      <div><span class="sub">Sessioni</span><b>${sess.length}</b></div></div>
    ${punti.length ? `<h2>1RM stimato</h2><div class="group chart-wrap">${grafico(punti)}
      <div class="legend"><span><i class="lg-raw"></i>sessione</span>${punti.length >= 4 ? '<span><i class="lg-trend"></i>tendenza (media 3 sessioni)</span>' : '<span>tendenza da 4 sessioni</span>'}</div></div>` : ''}
    <h2>Sessioni</h2>
    <div class="group tablewrap"><table><thead><tr><th>Data</th><th>Max</th><th>Volume</th><th>1RM</th></tr></thead><tbody>
      ${rows.map(({ x, st }) => `<tr><td>${fmtDate(x.allenamento.inizio)}<div class="sub">${riassunto(x.sets)}</div></td>
        <td>${fmtNum(st.max, 2)}</td><td>${fmtNum(st.volume, 0)}</td><td>${fmtNum(st.e1rm)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="footnote">${TIPI[es.tipo] || ''}${es.tipo === 'corpo' ? ' (peso corporeo + zavorra)' : es.tipo === 'manubri' ? ' (kg per manubrio)' : ''}. Solo serie di lavoro. Volume = Σ kg × ripetizioni. 1RM stimato con la formula di Epley, solo serie fino a 10 ripetizioni.</div>`;
};

// ---------- Impostazioni ----------
SCREENS.impostazioni = () => {
  topbar('Impostazioni', { backBtn: false });
  const ub = S.meta.ultimoBackup, pc = S.meta.pesoCorporeo;
  return `<h2>Allenamento</h2>
    ${grp(navRow('Schede', '', 'schede', '', schedeOrdinate().length) + navRow('Catalogo esercizi', '', 'groups', '', S.esercizi.size)
      + `<button class="list-item" data-act="setPeso"><div class="grow title">Peso corporeo</div><span class="value">${pc != null ? `${fmtNum(pc)} kg` : 'non impostato'}</span>${CHEV}</button>`)}
    ${grp(rowBtn('Aggiungi esercizi dal catalogo predefinito', 'catalogoPredefinito'))}
    <h2>Apple Watch</h2>
    ${grp(`<button class="list-item" data-act="setEta"><div class="grow title">Età</div><span class="value">${S.meta.eta ? `${S.meta.eta} anni` : 'non impostata'}</span>${CHEV}</button>`
      + `<button class="list-item" data-act="setFcMax"><div class="grow title">FC massima</div><span class="value">${S.meta.fcMax ? `${S.meta.fcMax} bpm` : fcMassima() ? `${fcMassima()} bpm (stima)` : 'non impostata'}</span>${CHEV}</button>`
      + navRowSemplice('Come importare i dati del Watch', 'guidaSalute'))}
    <div class="footnote">Senza FC massima la stimo dall'età con la formula di Tanaka (208 − 0,7 × età).</div>
    <h2>Inserimento</h2>
    <div class="group">${opzione('Vista', 'vista', [['focus', 'Focus'], ['lista', 'Lista']], 'focus')}
      ${opzione('Mano', 'mano', [['destra', 'Destra'], ['sinistra', 'Sinistra']], 'destra')}
      ${opzione('Dimensione', 'dim', [['normale', 'Normale'], ['grande', 'Grande']], 'normale')}</div>
    <h2>Dati</h2>
    ${grp(rowBtn('Backup completo', 'backup') + rowBtn('Ripristina da backup', 'restore') + rowBtn('Esporta CSV per Excel', 'exportCSV'))}
    <div class="footnote">I dati sono salvati solo su questo iPhone. Ultimo backup: ${ub ? fmtDateLong(ub) : 'mai'}.<br>Palestra ${APP_VERSION}</div>`;
};

SCREENS.schede = () => {
  topbar('Schede');
  const att = schedeOrdinate(), arch = schedeOrdinate(true);
  const riga = (s, i, n) => `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="scheda" data-id="${s.id}"><div class="title">${esc(s.nome)}</div>
      <div class="sub">${plur(s.voci.length, 'esercizio', 'esercizi')}</div></button>
      ${n ? `<button class="iconbtn" data-act="moveScheda" data-id="${s.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
      <button class="iconbtn" data-act="moveScheda" data-id="${s.id}" data-d="1" ${i === n - 1 ? 'disabled' : ''} aria-label="Giù">↓</button>` : CHEV}</div>`;
  const b = bloccoIniziale();
  const blocco = b ? `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="scheda" data-id="${b.id}"><div class="title">${esc(b.nome)}</div>
      <div class="sub">${b.voci.length ? b.voci.map(v => esc(S.esercizi.get(v.esercizioId)?.nome || '?')).join(' + ') : 'nessun esercizio'}</div></button>
      <div class="seg"><button class="${S.meta.bloccoAttivo !== false ? 'on' : ''}" data-act="setBlocco" data-v="1">Attivo</button><button class="${S.meta.bloccoAttivo === false ? 'on' : ''}" data-act="setBlocco" data-v="0">Spento</button></div></div>`
    : rowBtn('Crea blocco iniziale', 'addBlocco');
  return `<h2>Blocco iniziale</h2>${grp(blocco)}
    <div class="footnote">Superserie fissa aggiunta all'inizio di ogni allenamento (scheda o libero).</div>
    <h2>Schede</h2>${grp(att.map((s, i) => riga(s, i, att.length)).join('') + rowBtn('Nuova scheda', 'addScheda'))}
    ${arch.length ? `<h2>Archiviate</h2>${grp(arch.map(s => riga(s, 0, 0)).join(''))}` : ''}
    <div class="footnote">Una scheda è un programma: esercizi, ordine e obiettivo (serie × ripetizioni).</div>`;
};

SCREENS.scheda = ({ id }) => {
  const s = S.schede.get(id); if (!s) return null;
  topbar(s.nome);
  const voci = s.voci.map((v, i) => {
    const e = S.esercizi.get(v.esercizioId);
    return `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="voce" data-id="${s.id}|${i}"><div class="title">${esc(e?.nome || 'Esercizio eliminato')}</div>
      <div class="sub">${obiettivo(v)}${e ? ` · ${esc(S.gruppi.get(e.gruppoId)?.nome || '')}` : ''}</div></button>
      <button class="iconbtn" data-act="moveVoce" data-id="${s.id}" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
      <button class="iconbtn" data-act="moveVoce" data-id="${s.id}" data-i="${i}" data-d="1" ${i === s.voci.length - 1 ? 'disabled' : ''} aria-label="Giù">↓</button></div>`;
  }).join('');
  const usata = [...S.allenamenti.values()].some(a => a.schedaId === s.id);
  if (s.blocco) return `<h2>Esercizi in superserie</h2>${grp(voci + rowBtn('Aggiungi esercizio', 'go', `data-s="schedaAdd" data-id="${s.id}"`))}
    <div class="footnote">Gli esercizi vengono eseguiti a giri (A1 → A2 → …). "Serie" = numero di giri. Tocca un esercizio per l'obiettivo.</div>
    <h2>Blocco</h2>${grp(rowBtn('Rinomina', 'renameScheda', `data-id="${s.id}"`) + rowBtn('Elimina blocco iniziale', 'deleteScheda', `data-id="${s.id}"`, 'danger'))}`;
  return `<h2>Esercizi</h2>${grp(voci + rowBtn('Aggiungi esercizio', 'go', `data-s="schedaAdd" data-id="${s.id}"`))}
    <div class="footnote">Tocca un esercizio per modificare l'obiettivo.</div>
    <h2>Scheda</h2>
    ${grp(rowBtn('Rinomina', 'renameScheda', `data-id="${s.id}"`)
      + (s.archiviata ? rowBtn('Ripristina scheda', 'unarchiveScheda', `data-id="${s.id}"`) : rowBtn('Archivia scheda', 'archiveScheda', `data-id="${s.id}"`, 'danger'))
      + (usata ? '' : rowBtn('Elimina scheda', 'deleteScheda', `data-id="${s.id}"`, 'danger')))}`;
};

SCREENS.schedaAdd = ({ id }) => {
  const s = S.schede.get(id); if (!s) return null;
  topbar('Aggiungi alla scheda');
  const presenti = s.voci.map(v => v.esercizioId);
  return gruppiOrdinati().map(g => {
    const es = eserciziDi(g.id);
    if (!es.length) return '';
    return `<h2>${esc(g.nome)}</h2>` + grp(es.map(e => presenti.includes(e.id)
      ? `<div class="list-item"><div class="grow title">${esc(e.nome)}</div><span class="badge done">✓</span></div>`
      : `<button class="list-item" data-act="addVoce" data-id="${s.id}" data-es="${e.id}"><div class="grow title">${esc(e.nome)}</div><span class="plus">+</span></button>`).join(''));
  }).join('') + '<button class="btn primary" data-act="back">Fatto</button>';
};

SCREENS.voce = ({ id }) => {
  const [sid, i] = String(id).split('|'); const s = S.schede.get(sid); const v = s?.voci[+i]; if (!v) return null;
  const e = S.esercizi.get(v.esercizioId);
  topbar(e?.nome || 'Esercizio');
  const st = (f, label, min, max) => `<div class="list-item"><div class="grow title">${label}</div>
    <button class="iconbtn round" data-act="stepVoce" data-id="${id}" data-f="${f}" data-d="-1" ${v[f] <= min ? 'disabled' : ''}>−</button>
    <span class="voce-val">${v[f]}</span>
    <button class="iconbtn round" data-act="stepVoce" data-id="${id}" data-f="${f}" data-d="1" ${v[f] >= max ? 'disabled' : ''}>+</button></div>`;
  return `<div class="caption">Obiettivo: <b>${obiettivo(v)}</b></div>
    ${grp(st('serie', 'Serie', 1, 10) + st('ripMin', 'Ripetizioni minime', 1, 50) + st('ripMax', 'Ripetizioni massime', 1, 50))}
    ${grp(rowBtn('Rimuovi dalla scheda', 'delVoce', `data-id="${id}"`, 'danger'))}
    <button class="btn primary" data-act="back">Fatto</button>`;
};

// --- Catalogo esercizi
SCREENS.groups = () => {
  topbar('Catalogo esercizi');
  const attivi = gruppiOrdinati(), arch = gruppiOrdinati(true);
  const riga = (g, i, n, archiviato) => `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="group" data-id="${g.id}">
        <div class="title">${esc(g.nome)}</div><div class="sub">${plur(eserciziDi(g.id).length, 'esercizio', 'esercizi')}</div></button>
      ${archiviato ? `<button class="iconbtn" data-act="unarchiveGroup" data-id="${g.id}" aria-label="Ripristina">↩︎</button>`
        : `<button class="iconbtn" data-act="moveGroup" data-id="${g.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
           <button class="iconbtn" data-act="moveGroup" data-id="${g.id}" data-d="1" ${i === n - 1 ? 'disabled' : ''} aria-label="Giù">↓</button>`}</div>`;
  return `<h2>Gruppi muscolari</h2>${grp(attivi.map((g, i) => riga(g, i, attivi.length, false)).join('') + rowBtn('Nuovo gruppo', 'addGroup'))}
    ${arch.length ? `<h2>Archiviati</h2>${grp(arch.map(g => riga(g, 0, 0, true)).join(''))}` : ''}`;
};

SCREENS.group = ({ id }) => {
  const g = S.gruppi.get(id); if (!g) return null;
  topbar(g.nome);
  const attivi = eserciziDi(id), arch = eserciziDi(id, true);
  const items = attivi.map((e, i) => `<div class="list-item">
      <button class="grow link-area" data-act="go" data-s="exMenu" data-id="${e.id}"><div class="title">${esc(e.nome)}</div>
      <div class="sub">${TIPI[e.tipo] || ''} · passo ${fmtNum(e.passoKg, 2)} kg</div></button>
      <button class="iconbtn" data-act="moveEx" data-id="${e.id}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Su">↑</button>
      <button class="iconbtn" data-act="moveEx" data-id="${e.id}" data-d="1" ${i === attivi.length - 1 ? 'disabled' : ''} aria-label="Giù">↓</button></div>`).join('');
  return `<h2>Esercizi</h2>${grp(items + rowBtn('Nuovo esercizio', 'addEx', `data-id="${id}"`))}
    ${arch.length ? `<h2>Archiviati</h2>` + grp(arch.map(e => navRow(`<span class="sub">${esc(e.nome)}</span>`, '', 'exMenu', e.id)).join('')) : ''}
    <h2>Gruppo</h2>
    ${grp(rowBtn('Rinomina gruppo', 'renameGroup', `data-id="${id}"`) + (g.archiviato
      ? rowBtn('Ripristina gruppo', 'unarchiveGroup', `data-id="${id}"`)
      : rowBtn('Archivia gruppo', 'archiveGroup', `data-id="${id}"`, 'danger')))}
    <div class="footnote">Tocca un esercizio per tipo, passo dei kg, nome e gruppo.</div>`;
};

SCREENS.exMenu = ({ id }) => {
  const e = S.esercizi.get(id); if (!e) return null;
  topbar(e.nome);
  const usato = [...S.svolti.values()].some(s => s.esercizioId === id) || [...S.schede.values()].some(s => s.voci.some(v => v.esercizioId === id));
  const altri = gruppiOrdinati().filter(g => g.id !== e.gruppoId);
  const tipi = Object.entries(TIPI).map(([k, l]) => `<button class="chip ${e.tipo === k ? 'on' : ''}" data-act="setTipo" data-id="${id}" data-t="${k}">${l}</button>`).join('');
  const passi = [1, 1.25, 2, 2.5, 5].map(p => `<button class="chip ${e.passoKg === p ? 'on' : ''}" data-act="setPasso" data-id="${id}" data-p="${p}">${fmtNum(p, 2)} kg</button>`).join('');
  return `<h2>Tipo</h2><div class="chips">${tipi}</div>
    <div class="footnote">${e.tipo === 'manubri' ? 'Inserisci i kg del singolo manubrio.' : e.tipo === 'corpo' ? 'Carico = peso corporeo + zavorra (negativa se assistita).' : '&nbsp;'}</div>
    <h2>Passo dei pulsanti − / +</h2><div class="chips">${passi}</div>
    <h2>Esercizio</h2>
    ${grp(rowBtn('Rinomina', 'renameEx', `data-id="${id}"`) + rowBtn('Andamento', 'go', `data-s="exerciseHistory" data-id="${id}"`))}
    ${altri.length ? `<h2>Sposta nel gruppo</h2>${grp(altri.map(g => rowBtn(esc(g.nome), 'moveExGroup', `data-id="${id}" data-g="${g.id}"`)).join(''))}` : ''}
    ${grp((e.archiviato ? rowBtn('Ripristina esercizio', 'unarchiveEx', `data-id="${id}"`)
      : rowBtn('Archivia', 'archiveEx', `data-id="${id}"`, 'danger'))
      + (usato ? '' : rowBtn('Elimina definitivamente', 'deleteEx', `data-id="${id}"`, 'danger')))}
    <div class="footnote">Un esercizio archiviato non compare nei nuovi allenamenti; il suo storico resta.</div>`;
};

// ---------- Catalogo predefinito ----------
const CATALOGO = {
  Petto: [['Panca piana', 'bilanciere'], ['Panca inclinata', 'bilanciere'], ['Panca piana manubri', 'manubri'], ['Panca inclinata manubri', 'manubri'], ['Croci ai cavi', 'macchina'], ['Chest press', 'macchina'], ['Dip', 'corpo']],
  Schiena: [['Trazioni', 'corpo'], ['Lat machine', 'macchina'], ['Rematore bilanciere', 'bilanciere'], ['Rematore manubrio', 'manubri'], ['Pulley basso', 'macchina'], ['Stacco da terra', 'bilanciere'], ['Pullover ai cavi', 'macchina']],
  Gambe: [['Squat', 'bilanciere'], ['Leg press', 'macchina'], ['Affondi manubri', 'manubri'], ['Stacco rumeno', 'bilanciere'], ['Leg extension', 'macchina'], ['Leg curl', 'macchina'], ['Hip thrust', 'bilanciere'], ['Calf in piedi', 'macchina']],
  Spalle: [['Military press', 'bilanciere'], ['Lento avanti manubri', 'manubri'], ['Alzate laterali', 'manubri'], ['Alzate posteriori', 'manubri'], ['Face pull', 'macchina'], ['Scrollate', 'manubri']],
  Bicipiti: [['Curl bilanciere', 'bilanciere'], ['Curl manubri', 'manubri'], ['Curl martello', 'manubri'], ['Curl ai cavi', 'macchina']],
  Tricipiti: [['French press', 'bilanciere'], ['Push down ai cavi', 'macchina'], ['Estensioni sopra la testa', 'manubri']],
  Addome: [['Crunch ai cavi', 'macchina'], ['Leg raise', 'corpo'], ['Ab wheel', 'corpo']],
};
async function aggiungiCatalogo() {
  const norm = s => s.trim().toLowerCase();
  const esistenti = new Set([...S.esercizi.values()].map(e => norm(e.nome)));
  const nuovi = Object.values(CATALOGO).flat().filter(([n]) => !esistenti.has(norm(n))).length;
  if (!nuovi) return toast('Hai già tutti gli esercizi del catalogo');
  if (!confirm(`Aggiungere ${nuovi} esercizi comuni al catalogo? Quelli che hai già con lo stesso nome vengono saltati.`)) return;
  const ops = []; let ordG = gruppiOrdinati().length;
  for (const [nomeG, lista] of Object.entries(CATALOGO)) {
    let g = [...S.gruppi.values()].find(x => norm(x.nome) === norm(nomeG));
    const daAgg = lista.filter(([n]) => !esistenti.has(norm(n)));
    if (!daAgg.length) continue;
    if (!g) { g = { id: uid(), nome: nomeG, ordine: ordG++, archiviato: false }; ops.push(['put', 'gruppi', g]); }
    let ord = eserciziDi(g.id).length;
    for (const [nome, tipo] of daAgg) ops.push(['put', 'esercizi', { id: uid(), gruppoId: g.id, nome, ordine: ord++, tipo, passoKg: PASSO_DEF[tipo], archiviato: false }]);
  }
  await write(ops); toast(`${nuovi} esercizi aggiunti`); render();
}

// ---------- Azioni ----------
// Rimuove serie non confermate ed esercizi senza serie confermate. Restituisce il numero di serie rimaste.
async function pulisci(aid) {
  const ops = []; let rimaste = 0;
  const svolti = svoltiDi(aid), rest = [];
  svolti.forEach(sv => {
    const tutte = serieDi(sv.id), ok = tutte.filter(s => s.confermata);
    tutte.filter(s => !s.confermata).forEach(s => ops.push(['del', 'serie', s.id]));
    if (!ok.length) ops.push(['del', 'svolti', sv.id]);
    else { ok.forEach((s, i) => s.n !== i + 1 && ops.push(['put', 'serie', { ...s, n: i + 1 }])); rest.push(sv); }
    rimaste += ok.length;
  });
  // ricompatta l'ordine e rimuove superserie rimaste con un solo esercizio
  rest.forEach((sv, i) => {
    const soloSS = sv.ss && !rest.some(o => o !== sv && o.ss === sv.ss);
    if (sv.ordine !== i || soloSS) ops.push(['put', 'svolti', { ...sv, ordine: i, ss: soloSS ? null : sv.ss }]);
  });
  await write(ops);
  return rimaste;
}
function opsEliminaAllenamento(aid) {
  const ops = [];
  for (const sv of svoltiDi(aid)) { serieDi(sv.id).forEach(s => ops.push(['del', 'serie', s.id])); ops.push(['del', 'svolti', sv.id]); }
  ops.push(['del', 'allenamenti', aid]);
  return ops;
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
  go: d => go(d.s, d.sv ? { sv: d.sv } : { id: d.id }),
  toggleSel: d => { const s = NAV.sel || (NAV.sel = []); const i = s.indexOf(d.id); i >= 0 ? s.splice(i, 1) : s.push(d.id); render(); },
  startScheda: d => avviaAllenamento({ schedaId: d.id }),
  startLibero: () => avviaAllenamento({ gruppiIds: gruppiOrdinati().map(g => g.id).filter(id => NAV.sel.includes(id)) }),
  async eseguiMigrazione() { await migra(); NAV.migrazione = false; toast('Dati aggiornati'); setTab(NAV.tab); },
  async addToWorkout(d) {
    const a = S.allenamenti.get(d.id);
    const { sv, ops } = opsNuovoSvolto(a, d.es, svoltiDi(a.id).length);
    await write(ops);
    NAV.stack.pop(); go('exercise', { sv: sv.id });
  },
  toggleRiordina: () => { NAV.riordina = !NAV.riordina; render(); },
  moveSv: async d => { const sv = S.svolti.get(d.id); await sposta('svolti', [...svoltiDi(sv.allenamentoId)], d.id, +d.d); render(); },
  async linkSv(d) {
    const list = svoltiDi(S.svolti.get(d.id).allenamentoId), i = list.findIndex(x => x.id === d.id), a = list[i], b = list[i + 1];
    if (!b) return;
    const ops = [];
    if (a.ss && b.ss === a.ss) { // scollega: dal successivo in poi diventa un blocco a parte
      const resto = []; let k = i + 1; while (k < list.length && list[k].ss === a.ss) resto.push(list[k++]);
      const nuovo = uid(); resto.forEach(x => ops.push(['put', 'svolti', { ...x, ss: resto.length > 1 ? nuovo : null }]));
      if (!(i > 0 && list[i - 1].ss === a.ss)) ops.push(['put', 'svolti', { ...a, ss: null }]);
    } else {
      const ss = a.ss || uid(); ops.push(['put', 'svolti', { ...a, ss }]);
      let k = i + 1; const old = b.ss;
      do { ops.push(['put', 'svolti', { ...list[k], ss }]); k++; } while (old && k < list.length && list[k].ss === old);
    }
    await write(ops); render();
  },
  async step(d) {
    const s = S.serie.get(d.id); const es = S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId);
    const delta = +d.d * (d.f === 'kg' ? (es.passoKg || 2.5) : 1);
    const min = d.f === 'kg' && es.tipo === 'corpo' ? -200 : 0;
    const v = Math.max(min, round((s[d.f] ?? 0) + delta, 2));
    await put('serie', { ...s, [d.f]: d.f === 'rip' ? Math.min(100, v) : Math.min(500, v) });
    render();
  },
  async confirm(d) {
    const s = S.serie.get(d.id), es = S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId);
    if (!s.confermata) { const ok = valida(s, es); if (ok !== true) return toast(ok); }
    await put('serie', { ...s, confermata: !s.confermata, ts: s.confermata ? null : adesso() }); render();
  },
  async confirmAll(d) {
    const es = S.esercizi.get(S.svolti.get(d.id).esercizioId);
    const daConf = serieDi(d.id).filter(x => !x.confermata && valida(x, es) === true);
    const ts = adesso(); await write(daConf.map(x => ['put', 'serie', { ...x, confermata: true, ts }]));
    toast(plur(daConf.length, 'serie confermata', 'serie confermate')); render();
  },
  async toggleRisc(d) { const s = S.serie.get(d.id); await put('serie', { ...s, tipo: s.tipo === 'risc' ? 'lavoro' : 'risc' }); render(); },
  async addSet(d) {
    const sets = serieDi(d.id), last = sets[sets.length - 1];
    await put('serie', { id: uid(), svoltoId: d.id, n: sets.length + 1, kg: last?.kg ?? null, rip: last?.rip ?? null, tipo: 'lavoro', confermata: false });
    render();
  },
  async delSet(d) {
    const s = S.serie.get(d.id);
    await eliminaConAnnulla('Serie eliminata', [['del', 'serie', s.id]]);
    render();
  },
  async finish(d) {
    const a = S.allenamenti.get(d.id);
    const n = svoltiDi(a.id).reduce((t, sv) => t + confermate(sv.id).length, 0);
    if (!n) { if (confirm('Nessuna serie confermata. Scartare l\'allenamento?')) { await write(opsEliminaAllenamento(a.id)); setTab('oggi'); } return; }
    if (!confirm(`Terminare l'allenamento? (${plur(n, 'serie confermata', 'serie confermate')}; quelle non confermate verranno scartate)`)) return;
    await pulisci(a.id);
    await put('allenamenti', { ...S.allenamenti.get(a.id), stato: 'concluso', fine: new Date().toISOString() });
    toast('Allenamento salvato'); setTab('oggi');
  },
  async discard(d) {
    if (!confirm('Annullare l\'allenamento in corso?')) return;
    await eliminaConAnnulla('Allenamento annullato', opsEliminaAllenamento(d.id)); setTab('oggi');
  },
  editWorkout: d => go('workout', { id: d.id }),
  async finishEdit(d) {
    const n = await pulisci(d.id); NAV.riordina = false;
    if (!n && confirm('Non ci sono più serie confermate. Eliminare l\'allenamento?')) {
      await eliminaConAnnulla('Allenamento eliminato', opsEliminaAllenamento(d.id)); return setTab('storico');
    }
    back();
  },
  async deleteWorkout(d) {
    if (!confirm('Eliminare questo allenamento?')) return;
    await eliminaConAnnulla('Allenamento eliminato', opsEliminaAllenamento(d.id)); back();
  },
  // Schede
  async addBlocco() {
    const s = { id: uid(), nome: 'Blocco iniziale', ordine: -1, archiviata: false, blocco: true, voci: [] };
    await write([['put', 'schede', s], ['put', 'meta', { key: 'bloccoAttivo', value: true }]]); go('scheda', { id: s.id });
  },
  async setBlocco(d) { await setMeta('bloccoAttivo', d.v === '1'); render(); },
  async addScheda() {
    const nome = chiediNome('Nome della scheda (es. A – Petto e tricipiti)'); if (!nome) return;
    const s = { id: uid(), nome, ordine: schedeOrdinate().length, archiviata: false, voci: [] };
    await put('schede', s); go('scheda', { id: s.id });
  },
  async renameScheda(d) { const s = S.schede.get(d.id); const nome = chiediNome('Nuovo nome', s.nome); if (nome) { await put('schede', { ...s, nome }); render(); } },
  moveScheda: async d => { await sposta('schede', schedeOrdinate(), d.id, +d.d); render(); },
  async archiveScheda(d) { await put('schede', { ...S.schede.get(d.id), archiviata: true }); back(); },
  async unarchiveScheda(d) { await put('schede', { ...S.schede.get(d.id), archiviata: false, ordine: schedeOrdinate().length }); render(); },
  async deleteScheda(d) { await eliminaConAnnulla('Scheda eliminata', [['del', 'schede', d.id]]); back(); },
  async addVoce(d) {
    const s = S.schede.get(d.id);
    await put('schede', { ...s, voci: [...s.voci, { esercizioId: d.es, serie: 3, ripMin: 8, ripMax: 12 }] }); render();
  },
  async moveVoce(d) {
    const s = S.schede.get(d.id), v = [...s.voci], i = +d.i, j = i + +d.d;
    if (j < 0 || j >= v.length) return; [v[i], v[j]] = [v[j], v[i]];
    await put('schede', { ...s, voci: v }); render();
  },
  async stepVoce(d) {
    const [sid, i] = d.id.split('|'), s = S.schede.get(sid), voci = s.voci.map(x => ({ ...x })), v = voci[+i];
    const lim = { serie: [1, 10], ripMin: [1, 50], ripMax: [1, 50] }[d.f];
    v[d.f] = Math.min(lim[1], Math.max(lim[0], v[d.f] + +d.d));
    if (d.f === 'ripMin' && v.ripMax < v.ripMin) v.ripMax = v.ripMin;
    if (d.f === 'ripMax' && v.ripMin > v.ripMax) v.ripMin = v.ripMax;
    await put('schede', { ...s, voci }); render();
  },
  async delVoce(d) {
    const [sid, i] = d.id.split('|'), s = S.schede.get(sid);
    await put('schede', { ...s, voci: s.voci.filter((_, k) => k !== +i) }); back();
  },
  // Catalogo
  async addGroup() {
    const nome = chiediNome('Nome del gruppo muscolare (es. Petto)'); if (!nome) return;
    await put('gruppi', { id: uid(), nome, ordine: gruppiOrdinati().length, archiviato: false }); render();
  },
  async renameGroup(d) { const g = S.gruppi.get(d.id); const nome = chiediNome('Nuovo nome', g.nome); if (nome) { await put('gruppi', { ...g, nome }); render(); } },
  async archiveGroup(d) {
    if (!confirm('Archiviare il gruppo? Non comparirà nell\'allenamento libero; lo storico resta.')) return;
    await put('gruppi', { ...S.gruppi.get(d.id), archiviato: true }); back();
  },
  async unarchiveGroup(d) { await put('gruppi', { ...S.gruppi.get(d.id), archiviato: false, ordine: gruppiOrdinati().length }); render(); },
  moveGroup: async d => { await sposta('gruppi', gruppiOrdinati(), d.id, +d.d); render(); },
  async addEx(d) {
    const nome = chiediNome('Nome dell\'esercizio (es. Panca piana)'); if (!nome) return;
    const e = { id: uid(), gruppoId: d.id, nome, ordine: eserciziDi(d.id).length, tipo: 'bilanciere', passoKg: 2.5, archiviato: false };
    await put('esercizi', e); render();
  },
  async renameEx(d) { const e = S.esercizi.get(d.id); const nome = chiediNome('Nuovo nome', e.nome); if (nome) { await put('esercizi', { ...e, nome }); render(); } },
  async setTipo(d) { const e = S.esercizi.get(d.id); await put('esercizi', { ...e, tipo: d.t, passoKg: PASSO_DEF[d.t] }); render(); },
  async setPasso(d) { await put('esercizi', { ...S.esercizi.get(d.id), passoKg: +d.p }); render(); },
  moveEx: async d => { const e = S.esercizi.get(d.id); await sposta('esercizi', eserciziDi(e.gruppoId), d.id, +d.d); render(); },
  async moveExGroup(d) { const e = S.esercizi.get(d.id); await put('esercizi', { ...e, gruppoId: d.g, ordine: eserciziDi(d.g).length }); toast('Esercizio spostato'); back(); },
  async archiveEx(d) { await put('esercizi', { ...S.esercizi.get(d.id), archiviato: true }); back(); },
  async unarchiveEx(d) { const e = S.esercizi.get(d.id); await put('esercizi', { ...e, archiviato: false, ordine: eserciziDi(e.gruppoId).length }); back(); },
  async deleteEx(d) { await eliminaConAnnulla('Esercizio eliminato', [['del', 'esercizi', d.id]]); back(); },
  catalogoPredefinito: () => aggiungiCatalogo(),
  async setPeso() {
    const r = prompt('Peso corporeo (kg)', S.meta.pesoCorporeo != null ? fmtNum(S.meta.pesoCorporeo) : '');
    if (r == null) return;
    const v = parseNum(r); if (v == null || v < 25 || v > 300) return toast('Peso non valido');
    const ops = [['put', 'meta', { key: 'pesoCorporeo', value: round(v, 1) }]];
    const a = allenamentoInCorso(); if (a) ops.push(['put', 'allenamenti', { ...a, pesoCorporeo: round(v, 1) }]);
    await write(ops); render();
  },
  backup: () => faiBackup(),
  restore: () => $('#restoreInput').click(),
  exportCSV: () => salvaFile(`palestra_${oggi()}.csv`, buildCSV(), 'text/csv'),
};

// ---------- Export, backup, ripristino ----------
const oggi = () => dayKey(Date.now());
function buildCSV() {
  const q = v => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const n = (v, d = 2) => v == null ? '' : String(round(v, d)).replace('.', ',');
  const righe = [['Data', 'Ora', 'Scheda', 'Gruppi allenamento', 'Gruppo esercizio', 'Esercizio', 'Tipo esercizio', 'Serie', 'Tipo serie',
    'Kg inseriti', 'Kg effettivi', 'Ripetizioni', 'Volume serie (kg)', '1RM stimato (kg)', 'PR', 'Peso corporeo', 'Nota esercizio', 'Nota allenamento', 'ID allenamento', 'FC media allenamento', 'FC max allenamento', 'Kcal attive allenamento', 'FC picco serie', 'Recupero serie (s)']];
  for (const a of [...conclusi()].reverse()) {
    const d = new Date(a.inizio), an = analisiSalute(a), ps = an && !an.vuoto ? datiSerieWatch(a, an) : new Map();
    const data = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    for (const sv of svoltiDi(a.id)) {
      const es = S.esercizi.get(sv.esercizioId), pr = recordDi(sv);
      for (const s of confermate(sv.id)) {
        const risc = s.tipo === 'risc', k = kgEff(s.kg, es, a);
        righe.push([data, fmtTime(a.inizio), S.schede.get(a.schedaId)?.nome || '', nomeGruppi(a.gruppiIds || []), S.gruppi.get(es?.gruppoId)?.nome || '',
          es?.nome || '', TIPI[es?.tipo] || '', s.n, risc ? 'Riscaldamento' : 'Lavoro', n(s.kg), n(k), s.rip,
          risc ? '' : n(Math.max(0, k) * s.rip), risc ? '' : n(e1rm(k, s.rip), 1), pr.has(s.id) ? 'PR' : '', n(a.pesoCorporeo, 1), sv.nota, a.nota, a.id,
          an && !an.vuoto ? n(an.media, 0) : '', an && !an.vuoto ? an.max : '', an && !an.vuoto ? n(an.kcalAtt, 0) : '',
          ps.get(s.id)?.picco ?? '', ps.get(s.id)?.rec ?? '']);
        (s.drop || []).forEach((dr, i) => { const kd = kgEff(dr.kg, es, a);
          righe.push([data, fmtTime(a.inizio), S.schede.get(a.schedaId)?.nome || '', nomeGruppi(a.gruppiIds || []), S.gruppi.get(es?.gruppoId)?.nome || '',
            es?.nome || '', TIPI[es?.tipo] || '', `${s.n}.${i + 1}`, 'Drop', n(dr.kg), n(kd), dr.rip, n(Math.max(0, kd) * (dr.rip || 0)), '', '', n(a.pesoCorporeo, 1), sv.nota, a.nota, a.id, '', '', '', '', '']); });
      }
    }
  }
  return '\uFEFF' + righe.map(r => r.map(q).join(';')).join('\r\n'); // BOM + ';' per Excel in italiano
}
function buildBackup() {
  const dati = {}; STORES.forEach(s => (dati[s] = [...S[s].values()]));
  return JSON.stringify({ app: 'palestra', versione: 2, esportato: new Date().toISOString(), meta: { pesoCorporeo: S.meta.pesoCorporeo ?? null, eta: S.meta.eta ?? null, fcMax: S.meta.fcMax ?? null }, dati });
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
  const base = ['gruppi', 'esercizi', 'allenamenti', 'svolti', 'serie'];
  if (b?.app !== 'palestra' || !b.dati || !base.every(s => Array.isArray(b.dati[s]))) return toast('Non è un backup di Palestra');
  if (!confirm(`Ripristinare il backup del ${fmtDateLong(b.esportato)} (${b.dati.allenamenti.length} allenamenti)? I dati attuali verranno sostituiti.`)) return;
  const ops = STORES.map(s => ['clear', s, null]);
  STORES.forEach(s => (b.dati[s] || []).forEach(o => ops.push(['put', s, o])));
  for (const k of ['pesoCorporeo', 'eta', 'fcMax']) if (b.meta?.[k] != null) ops.push(['put', 'meta', { key: k, value: b.meta[k] }]);
  await write(ops);
  if (serveMigrazione()) await migra(); // backup della versione 1
  NAV.migrazione = false; toast('Backup ripristinato'); NAV.sel = []; setTab('impostazioni');
}

// ---------- Inserimento rapido: vista focus ----------
const opzione = (label, key, valori, def) => `<div class="list-item opt"><div class="grow title">${label}</div><div class="seg">${valori.map(([v, l]) =>
  `<button class="${(S.meta[key] || def) === v ? 'on' : ''}" data-act="setOpt" data-k="${key}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
function sostituisci(s, p) { NAV.stack[NAV.stack.length - 1] = { s, p }; render(); window.scrollTo(0, 0); }
// Prossima serie da fare: dall'esercizio indicato in avanti nell'ordine dell'allenamento, poi dall'inizio.
function prossimo(aid, daSvId) {
  const list = svoltiDi(aid); if (!list.length) return null;
  const i = Math.max(0, list.findIndex(x => x.id === daSvId));
  for (let k = 0; k < list.length; k++) {
    const sv = list[(i + k) % list.length], sets = serieDi(sv.id), j = sets.findIndex(x => !x.confermata);
    if (j >= 0) return { sv, set: sets[j], n: j + 1 };
  }
  return null;
}
const strVal = (s, f) => s[f] == null ? '' : f === 'kg' ? fmtNum(s.kg, 2) : String(s.rip);
const segDi = (s, k) => (k && s.drop?.[k - 1]) || s;
function focusState(svId) {
  const sets = serieDi(svId);
  let f = NAV.f;
  if (!f || f.sv !== svId || !S.serie.has(f.setId) || S.serie.get(f.setId).svoltoId !== svId) {
    const p = sets.find(x => !x.confermata) || sets[sets.length - 1];
    f = NAV.f = { sv: svId, setId: p?.id, field: 'kg', buf: null, fresh: true }; NAV.fMult = 1;
  }
  return f;
}
function flash() { const el = $('#flash'); el.classList.remove('go'); void el.offsetWidth; el.classList.add('go'); }

SCREENS.focus = ({ sv: svId }) => {
  const sv = S.svolti.get(svId); if (!sv) return null;
  const es = S.esercizi.get(sv.esercizioId), a = S.allenamenti.get(sv.allenamentoId); if (!es || !a) return null;
  try { localStorage.setItem('ultimoSv', svId); } catch (e) { /* ignora */ }
  topbar(es.nome, { right: `<button class="more top" data-act="sheetFocus" aria-label="Altre azioni">•••</button>` });
  const sets = serieDi(svId);
  if (!sets.length) return `<div class="empty">Nessuna serie.<button class="btn primary" data-act="fAddSet">Aggiungi serie</button></div>`;
  const f = focusState(svId), cur = S.serie.get(f.setId), iSet = sets.indexOf(cur);
  const svolti = svoltiDi(a.id);
  const uv = ultimaVolta(es.id, a), ref = uv?.sets[iSet], pr = recordDi(sv);
  const risc = cur.tipo === 'risc';
  if (f.seg && !cur.drop?.[f.seg - 1]) f.seg = 0;
  const seg = segDi(cur, f.seg);
  const val = fld => (f.field === fld && f.buf != null) ? f.buf : strVal(seg, fld);
  const segs = cur.drop?.length ? `<div class="segs">${[cur, ...cur.drop].map((x, k) => `${k ? '<span class="sep">›</span>' : ''}<button class="seg-chip ${(f.seg || 0) === k ? 'on' : ''}" data-act="fSeg" data-k="${k}">${x.kg == null ? '–' : fmtNum(x.kg, 2)}×${x.rip ?? '–'}</button>`).join('')}</div>` : '';
  const box = (fld, unit) => `<button class="vbox ${f.field === fld ? 'on' : ''}" data-act="fField" data-f="${fld}">
      <span class="vnum">${esc(val(fld)) || '<span class="ph">–</span>'}</span><span class="vunit">${unit}</span></button>`;
  let nL = 0;
  const dots = sets.map(x => {
    const lab = x.tipo === 'risc' ? 'R' : String(++nL);
    return `<button class="sdot ${x.confermata ? 'done' : ''} ${x.id === cur.id ? 'cur' : ''} ${x.tipo === 'risc' ? 'risc' : ''}" data-act="fSet" data-id="${x.id}">${lab}</button>`;
  }).join('') + `<button class="sdot add" data-act="fAddSet" aria-label="Aggiungi serie">+</button>`;
  // Tastierino 4 colonne: 1 2 3 ⌫ / 4 5 6 (, o ±) / 7 8 9 [Kg↔Rip] / 0 [Kg↔Rip]
  const tasti = ['1', '2', '3', '⌫', '4', '5', '6', es.tipo === 'corpo' && f.field === 'kg' ? '±' : (f.field === 'kg' ? ',' : ''), '7', '8', '9', '0'];
  const lab = etichetteSuperserie(svolti).get(sv.id);
  const info = `${lab ? `<span class="ss">${lab}</span> ` : ''}${f.seg ? `<span class="risc-tag drop-tag">Drop ${f.seg}</span> · ` : ''}${risc ? '<span class="risc-tag">Riscaldamento</span> · ' : ''}${ref ? `Ultima: <b>${fmtNum(ref.kg, 2)} × ${ref.rip}${fmtDrop(ref)}</b>` : 'Prima volta'}${pr.has(cur.id) ? ' <span class="pr">PR</span>' : ''}`;
  return `<div class="focus">
    <div class="finfo">${info}</div>
    <div class="vboxes ${cur.confermata ? 'confirmed' : ''} ${risc ? 'warmup' : ''}">${box('kg', es.tipo === 'corpo' ? 'kg zavorra' : 'kg')}${box('rip', 'rip')}</div>
    ${segs}<div class="sdots">${dots}</div>
    <div class="keypad">${tasti.map(k => k ? `<button data-act="key" data-k="${k}"${k === '0' ? ' class="k0"' : ''}>${k}</button>` : '<span></span>').join('')}
      <button class="ktoggle" data-act="fField" data-f="${f.field === 'kg' ? 'rip' : 'kg'}">${f.field === 'kg' ? 'Rip<span>›</span>' : '<span>‹</span>Kg'}</button></div>
    ${cur.confermata
      ? `<button class="btn fconfirm done" data-act="fAvanti">Serie confermata · Avanti ›</button>`
      : `<div class="frow"><button class="mult ${(NAV.fMult || 1) > 1 ? 'on' : ''}" data-act="fMult" aria-label="Numero di serie uguali">×${NAV.fMult || 1}</button>
        <button class="mult drop" data-act="fAddDrop" aria-label="Aggiungi drop">+ Drop</button>
        <button class="btn fconfirm" data-act="fConfirm"><svg viewBox="0 0 24 24" width="24" height="24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>${(NAV.fMult || 1) > 1 ? `Conferma ${NAV.fMult} serie` : 'Conferma serie'}</button></div>`}
  </div>`;
};

function avanza(svId) {
  const sv = S.svolti.get(svId), sets = serieDi(svId);
  const curId = NAV.f?.setId, i = sets.findIndex(x => x.id === curId);
  // Superserie: si alterna giro per giro (A1 → A2 → A3 → A1 …).
  const gruppo = sv.ss ? svoltiDi(sv.allenamentoId).filter(x => x.ss === sv.ss) : [];
  if (gruppo.length > 1) {
    const g0 = gruppo.indexOf(sv);
    for (let k = 1; k <= gruppo.length; k++) {
      const g = gruppo[(g0 + k) % gruppo.length], u = serieDi(g.id).find(x => !x.confermata);
      if (!u) continue;
      NAV.f = { sv: g.id, setId: u.id, field: 'kg', buf: null, fresh: true };
      return g.id === svId ? render() : sostituisci('focus', { sv: g.id });
    }
    const p = prossimo(sv.allenamentoId, gruppo[gruppo.length - 1].id);
    if (p) { NAV.f = { sv: p.sv.id, setId: p.set.id, field: 'kg', buf: null, fresh: true }; toast(`Avanti: ${S.esercizi.get(p.sv.esercizioId)?.nome}`); return sostituisci('focus', { sv: p.sv.id }); }
    NAV.f = null; toast('Tutte le serie confermate'); return back();
  }
  const next = sets.slice(i + 1).find(x => !x.confermata) || sets.find(x => !x.confermata);
  if (next) { NAV.f = { sv: svId, setId: next.id, field: 'kg', buf: null, fresh: true }; return render(); }
  const p = prossimo(sv.allenamentoId, svId);
  if (p) {
    NAV.f = { sv: p.sv.id, setId: p.set.id, field: 'kg', buf: null, fresh: true };
    toast(`Avanti: ${S.esercizi.get(p.sv.esercizioId)?.nome}`);
    return sostituisci('focus', { sv: p.sv.id });
  }
  NAV.f = null; toast('Tutte le serie confermate'); back();
}
function salvaValore(s, field, v, seg = 0) {
  const es = S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId);
  if (v != null) v = field === 'rip' ? Math.min(100, Math.max(0, Math.round(v))) : Math.min(500, Math.max(es.tipo === 'corpo' ? -200 : 0, round(v, 2)));
  const nuova = seg ? { ...s, drop: s.drop.map((d, i) => i === seg - 1 ? { ...d, [field]: v } : d) } : { ...s, [field]: v };
  if (s.confermata && valida(nuova, es) !== true) return Promise.resolve();
  return put('serie', nuova);
}
function openSheet(titolo, voci) {
  const el = $('#sheet');
  el.innerHTML = `<div class="sheet-bg" data-act="closeSheet"></div><div class="sheet-panel">
    ${titolo ? `<div class="sheet-title">${esc(titolo)}</div>` : ''}
    <div class="group">${voci.filter(Boolean).map(([l, act, attrs = '', cls = '']) => rowBtn(l, act, attrs, cls)).join('')}</div>
    <div class="group">${rowBtn('Chiudi', 'closeSheet', '', 'bold')}</div></div>`;
  el.hidden = false;
}

Object.assign(ACTIONS, {
  openSv(d) { NAV.f = null; go((S.meta.vista || 'focus') === 'lista' ? 'exercise' : 'focus', { sv: d.sv }); },
  toFocus: d => { NAV.f = null; sostituisci('focus', { sv: d.sv }); },
  toList: d => sostituisci('exercise', { sv: d.sv }),
  async setOpt(d) { await setMeta(d.k, d.v); render(); },
  closeSheet: () => { $('#sheet').hidden = true; },
  fField(d) { Object.assign(NAV.f, { field: d.f, buf: null, fresh: true }); render(); },
  fSeg(d) { Object.assign(NAV.f, { seg: +d.k, field: 'kg', buf: null, fresh: true }); render(); },
  async fAddDrop() {
    const f = NAV.f, s = S.serie.get(f.setId);
    await put('serie', { ...s, drop: [...(s.drop || []), { kg: null, rip: null }] });
    Object.assign(f, { seg: (s.drop?.length || 0) + 1, field: 'kg', buf: null, fresh: true }); render();
  },
  async togliDrop(d) {
    $('#sheet').hidden = true;
    const s = S.serie.get(d.id); if (!s?.drop?.length) return;
    const drop = s.drop.slice(0, -1);
    const { drop: _, ...resto } = s;
    await put('serie', drop.length ? { ...s, drop } : resto);
    if (NAV.f) NAV.f.seg = 0; render();
  },
  fMult() { NAV.fMult = (NAV.fMult || 1) >= 10 ? 1 : (NAV.fMult || 1) + 1; render(); },
  fSet(d) { NAV.fMult = 1; NAV.f = { sv: S.serie.get(d.id).svoltoId, setId: d.id, field: 'kg', buf: null, fresh: true }; render(); },
  async key(d) {
    const f = NAV.f, s = S.serie.get(f.setId), fld = f.field, k = d.k, sg = segDi(s, f.seg);
    let b = f.fresh ? '' : (f.buf ?? strVal(sg, fld));
    if (k === '⌫') b = f.fresh ? strVal(sg, fld).slice(0, -1) : b.slice(0, -1);
    else if (k === ',') { if (!b.includes(',')) b = (b === '' || b === '-' ? b + '0' : b) + ','; }
    else if (k === '±') { const base = f.fresh ? strVal(sg, fld) : b; b = base.startsWith('-') ? base.slice(1) : '-' + base; }
    else {
      const dec = b.includes(',') ? b.split(',')[1].length : 0;
      if (fld === 'rip' ? b.length < 3 : (b.replace('-', '').length < 6 && dec < 2)) b = (b === '0' ? '' : b === '-0' ? '-' : b) + k;
    }
    f.buf = b; f.fresh = false;
    await salvaValore(s, fld, parseNum(b), f.seg || 0);
    render();
  },
  async fConfirm() {
    const f = NAV.f, s = S.serie.get(f.setId), es = S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId);
    const ok = valida(s, es); if (ok !== true) return toast(ok);
    // Con ×N la stessa serie (kg, ripetizioni, tipo) viene confermata N volte: usa le serie successive
    // non confermate e, se non bastano, ne aggiunge di nuove.
    const n = NAV.fMult || 1; NAV.fMult = 1;
    const tutte = serieDi(s.svoltoId), dopo = tutte.slice(tutte.indexOf(s) + 1).filter(x => !x.confermata).slice(0, n - 1);
    const ts = adesso(), ops = [['put', 'serie', { ...s, confermata: true, ts }]];
    const cp = s.drop?.length ? { drop: s.drop.map(d => ({ ...d })) } : {};
    dopo.forEach(x => ops.push(['put', 'serie', { ...x, kg: s.kg, rip: s.rip, tipo: s.tipo, ...cp, confermata: true, ts }]));
    let ultimo = dopo.length ? dopo[dopo.length - 1].id : s.id;
    for (let k = dopo.length; k < n - 1; k++) {
      const id = uid(); ultimo = id;
      ops.push(['put', 'serie', { id, svoltoId: s.svoltoId, n: tutte.length + 1 + k - dopo.length, kg: s.kg, rip: s.rip, tipo: s.tipo, ...cp, confermata: true, ts }]);
    }
    await write(ops);
    if (n > 1) toast(`${n} serie confermate`);
    f.setId = ultimo; flash(); avanza(f.sv);
  },
  fAvanti() { avanza(NAV.f.sv); },
  sheetFocus() {
    const f = NAV.f, s = f && S.serie.get(f.setId), sv = f?.sv || NAV.stack[NAV.stack.length - 1].p.sv;
    openSheet(s ? `${s.tipo === 'risc' ? 'Riscaldamento' : 'Serie'} ${serieDi(sv).indexOf(s) + 1}` : '', [
      s && [s.tipo === 'risc' ? 'Segna come serie di lavoro' : 'Segna come riscaldamento', 'toggleRisc', `data-id="${s.id}"`],
      ['Aggiungi serie', 'fAddSet'],
      s?.drop?.length && ['Togli l\'ultimo drop', 'togliDrop', `data-id="${s.id}"`],
      s?.confermata && ['Togli la conferma', 'unconfirm', `data-id="${s.id}"`],
      s && ['Elimina serie', 'fDelSet', `data-id="${s.id}"`, 'danger'],
      ['Nota esercizio', 'fNota', `data-sv="${sv}"`],
      ['Passa alla vista lista', 'toList', `data-sv="${sv}"`]]);
  },
  sheetSet(d) {
    const s = S.serie.get(d.id);
    openSheet('', [[s.tipo === 'risc' ? 'Segna come serie di lavoro' : 'Segna come riscaldamento', 'toggleRisc', `data-id="${s.id}"`],
      s.drop?.length && ['Togli l\'ultimo drop', 'togliDrop', `data-id="${s.id}"`],
      ['Elimina serie', 'delSet', `data-id="${s.id}"`, 'danger']]);
  },
  async fAddSet() {
    const svId = NAV.stack[NAV.stack.length - 1].p.sv;
    await ACTIONS.addSet({ id: svId });
    const sets = serieDi(svId); NAV.f = { sv: svId, setId: sets[sets.length - 1].id, field: 'kg', buf: null, fresh: true }; render();
  },
  async fDelSet(d) { NAV.f = null; await ACTIONS.delSet(d); },
  async unconfirm(d) { await put('serie', { ...S.serie.get(d.id), confermata: false, ts: null }); render(); },
  async fNota(d) {
    const sv = S.svolti.get(d.sv), v = prompt('Nota esercizio', sv.nota || '');
    if (v != null) { await put('svolti', { ...sv, nota: v.trim() }); toast('Nota salvata'); }
  },
});

// ---------- Eventi ----------
document.addEventListener('click', e => {
  const tabBtn = e.target.closest('#tabbar button');
  if (tabBtn) return setTab(tabBtn.dataset.tab);
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.closest('#sheet')) $('#sheet').hidden = true;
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
    if (s.confermata && valida({ ...s, [d.input]: v }, S.esercizi.get(S.svolti.get(s.svoltoId).esercizioId)) !== true) return;
    put('serie', { ...s, [d.input]: v });
  }
});
// Uscendo dal campo, si mostra il valore effettivamente salvato.
document.addEventListener('change', e => {
  const el = e.target; if (!el.matches('.field input')) return;
  const v = S.serie.get(el.dataset.id)?.[el.dataset.input];
  el.value = v == null ? '' : (el.dataset.input === 'kg' ? fmtNum(v, 2) : v);
});
document.addEventListener('focusin', e => { if (e.target.matches('.field input')) setTimeout(() => e.target.select(), 0); });
$('#restoreInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f) await ripristina(await f.text());
});

// ---------- Apple Watch: dati di Salute dal Comando Rapido ----------
// Il Comando Rapido produce un testo a sezioni (#FC_ORE, #FC_VALORI, #KCAL_ORE, #KCAL_VALORI, facoltative #RIPOSO_…),
// una riga per campione. Sono accettate anche righe "data;valore". Le date possono essere ISO 8601 o nel formato italiano.
const MESI = { gen: 0, feb: 1, mar: 2, apr: 3, mag: 4, giu: 5, lug: 6, ago: 7, set: 8, ott: 9, nov: 10, dic: 11,
  jan: 0, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, dec: 11 };
function parseData(txt) {
  const s = String(txt).trim(); if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) { const t = Date.parse(s.replace(' ', 'T')); return isNaN(t) ? null : Math.round(t / 1000); }
  const m = s.match(/(\d{1,2})[\s/.-]+([A-Za-zàé]+|\d{1,2})\.?[\s/.-]+(\d{2,4})\D+?(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?/);
  if (!m) return null;
  const mese = /^\d+$/.test(m[2]) ? +m[2] - 1 : MESI[m[2].slice(0, 3).toLowerCase()];
  if (mese == null || mese < 0 || mese > 11) return null;
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  return Math.round(new Date(y, mese, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime() / 1000);
}
function parseValore(txt) {
  const m = String(txt).match(/-?\d+(?:[.,]\d+)?/); return m ? parseFloat(m[0].replace(',', '.')) : null;
}
function parseFileSalute(testo) {
  const liste = { fc: { ore: [], val: [], righe: [] }, kcal: { ore: [], val: [], righe: [] }, rip: { ore: [], val: [], righe: [] } };
  let tipo = null, parte = null;
  for (const raw of String(testo).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const l = raw.trim(); if (!l) continue;
    if (l.startsWith('#')) {
      const h = l.slice(1).toUpperCase();
      tipo = /RIPOSO|RESTING|BASAL/.test(h) ? 'rip' : /KCAL|ATTIV|ACTIVE|ENERG/.test(h) ? 'kcal' : /FC|CARD|HEART|BPM/.test(h) ? 'fc' : null;
      parte = /VAL/.test(h) ? 'val' : /ORE|DAT|TIME|ORA/.test(h) ? 'ore' : 'righe';
      continue;
    }
    if (!tipo) continue;
    const L = liste[tipo];
    if (parte === 'ore') L.ore.push(parseData(l));
    else if (parte === 'val') L.val.push(parseValore(l));
    else { const p = l.split(/[;\t|]/); if (p.length >= 2) L.righe.push([parseData(p.slice(0, -1).join(' ')), parseValore(p[p.length - 1])]); }
  }
  const out = {};
  for (const [k, L] of Object.entries(liste)) {
    const n = Math.min(L.ore.length, L.val.length), pts = L.righe.slice();
    for (let i = 0; i < n; i++) pts.push([L.ore[i], L.val[i]]);
    out[k] = pts.filter(([t, v]) => t != null && v != null && isFinite(v)).sort((x, y) => x[0] - y[0]);
  }
  out.fc = out.fc.filter(([, v]) => v >= 25 && v <= 250);
  return out;
}
const fcMassima = () => S.meta.fcMax || (S.meta.eta ? Math.round(208 - 0.7 * S.meta.eta) : null);
const finestra = a => ({ da: Math.round(+new Date(a.salute?.da || a.inizio) / 1000), a: Math.round(+new Date(a.salute?.a || a.fine || a.inizio) / 1000) });
// Riepilogo dei dati del Watch nella finestra dell'allenamento. Medie e zone pesate sul tempo (ogni campione vale fino al successivo, max 60 s).
function analisiSalute(a) {
  const h = a.salute; if (!h) return null;
  const w = finestra(a), fc = h.fc.filter(([t]) => t >= w.da && t <= w.a);
  if (!fc.length) return { vuoto: true, ...w };
  const fm = fcMassima(), zone = [0, 0, 0, 0, 0];
  let pesi = 0, somma = 0;
  fc.forEach(([t, v], i) => {
    const p = Math.max(1, Math.min(60, (fc[i + 1]?.[0] ?? w.a) - t)); pesi += p; somma += v * p;
    if (fm) { const r = v / fm; zone[r < 0.6 ? 0 : r < 0.7 ? 1 : r < 0.8 ? 2 : r < 0.9 ? 3 : 4] += p; }
  });
  const somma2 = arr => arr.filter(([t]) => t >= w.da && t <= w.a).reduce((x, [, v]) => x + v, 0);
  const kcalAtt = h.kcal?.length ? somma2(h.kcal) : (h.workout?.kcal ?? null), kcalRip = h.rip?.length ? somma2(h.rip) : null;
  const vals = fc.map(x => x[1]);
  return { ...w, fc, media: somma / pesi, max: Math.max(...vals), min: Math.min(...vals), kcalAtt, kcalRip,
    kcalTot: kcalAtt != null && kcalRip != null ? kcalAtt + kcalRip : null, zone: fm ? zone : null, fm };
}
// Per serie (solo serie con orario di conferma): picco FC tra 90 s prima e 15 s dopo la conferma; recupero = tempo dalla serie precedente.
function datiSerieWatch(a, an) {
  const out = new Map();
  const sets = svoltiDi(a.id).flatMap(sv => confermate(sv.id)).filter(s => s.ts).map(s => ({ s, t: Math.round(+new Date(s.ts) / 1000) })).sort((x, y) => x.t - y.t);
  let prec = null;
  for (const { s, t } of sets) {
    const fin = an.fc.filter(([u]) => u >= t - 90 && u <= t + 15).map(x => x[1]);
    out.set(s.id, { picco: fin.length ? Math.max(...fin) : null, rec: prec != null && t > prec ? t - prec : null });
    if (t > prec || prec == null) prec = t;
  }
  return out;
}
const mmss = sec => sec == null ? '—' : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const hhmm = sec => fmtTime(new Date(sec * 1000).toISOString());
function graficoFC(an, a) {
  const W = 340, H = 180, L = 30, R = 8, T = 18, B = 22, t0 = an.da, t1 = Math.max(an.a, t0 + 60);
  let lo = Math.min(...an.fc.map(x => x[1])), hi = Math.max(...an.fc.map(x => x[1]));
  lo = Math.floor((lo - 5) / 10) * 10; hi = Math.ceil((hi + 5) / 10) * 10;
  const X = t => L + ((t - t0) / (t1 - t0)) * (W - L - R), Y = y => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
  // Fasce degli esercizi (dalle conferme delle serie)
  let bande = '';
  svoltiDi(a.id).forEach((sv, i) => {
    const ts = confermate(sv.id).filter(s => s.ts).map(s => Math.round(+new Date(s.ts) / 1000)).filter(t => t >= t0 - 120 && t <= t1);
    if (!ts.length) return;
    const x0 = X(Math.max(t0, Math.min(...ts) - 90)), x1 = X(Math.min(t1, Math.max(...ts) + 5));
    const nome = (S.esercizi.get(sv.esercizioId)?.nome || '').slice(0, Math.max(0, Math.floor((x1 - x0) / 5.5)));
    bande += `<rect class="band ${i % 2 ? 'b2' : ''}" x="${x0.toFixed(1)}" y="${T}" width="${Math.max(2, x1 - x0).toFixed(1)}" height="${H - T - B}"/>`
      + (nome ? `<text class="bl" x="${(x0 + 2).toFixed(1)}" y="${T - 5}">${esc(nome)}</text>` : '');
  });
  const passo = Math.max(1, Math.ceil(an.fc.length / 400)), pts = an.fc.filter((_, i) => i % passo === 0);
  const path = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const righe = [lo, (lo + hi) / 2, hi].map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="g"/><text x="${L - 5}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${Math.round(v)}</text>`).join('');
  const im = an.fc.find(x => x[1] === an.max);
  return `<svg class="chart fc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Frequenza cardiaca durante l'allenamento">${bande}${righe}
    <path class="hr" d="${path}"/>${im ? `<circle class="hrmax" cx="${X(im[0]).toFixed(1)}" cy="${Y(im[1]).toFixed(1)}" r="3.5"/>` : ''}
    <text x="${L}" y="${H - 5}">${hhmm(t0)}</text><text x="${W - R}" y="${H - 5}" text-anchor="end">${hhmm(t1)}</text></svg>`;
}
const ZONE = [['Z1', '< 60%'], ['Z2', '60–70%'], ['Z3', '70–80%'], ['Z4', '80–90%'], ['Z5', '> 90%']];
function sezioneWatch(a) {
  const an = analisiSalute(a);
  const carica = rowBtn(a.salute ? 'Ricarica dati Apple Watch' : 'Carica dati Apple Watch', 'saluteMenu', `data-id="${a.id}"`);
  if (!an) return `<h2>Apple Watch</h2>${grp(carica + navRowSemplice('Come importare i dati del Watch', 'guidaSalute'))}`;
  const azioni = grp(rowBtn('Correggi orari', 'saluteOrari', `data-id="${a.id}"`) + carica + rowBtn('Rimuovi dati Apple Watch', 'saluteRimuovi', `data-id="${a.id}"`, 'danger'));
  if (an.vuoto) return `<h2>Apple Watch</h2><div class="footnote" style="margin:0 16px 10px">Nessun dato di frequenza cardiaca tra ${hhmm(an.da)} e ${hhmm(an.a)}. Controlla gli orari o carica il file del giorno giusto.</div>${azioni}`;
  const cella = (t, v, u = '') => `<div><span class="sub">${t}</span><b>${v}${u ? ` <small>${u}</small>` : ''}</b></div>`;
  const tot = an.zone ? an.zone.reduce((x, y) => x + y, 0) : 0;
  const zone = an.zone ? `<div class="group zone">${an.zone.map((z, i) => `<div class="zrow"><span class="zl">${ZONE[i][0]} <small>${ZONE[i][1]}</small></span>
      <span class="zbar"><i class="z${i + 1}" style="width:${tot ? (z / tot * 100).toFixed(1) : 0}%"></i></span><span class="zt">${mmss(z)}</span></div>`).join('')}</div>
      <div class="footnote">Zone sulla FC massima di ${an.fm} bpm${S.meta.fcMax ? '' : ' (stimata dall\'età)'}.</div>`
    : `<div class="footnote">Per le zone cardiache imposta l'età o la FC massima in Impostazioni.</div>`;
  return `<h2>Apple Watch</h2>
    <div class="stat">${cella('Durata', mmss(an.a - an.da).replace(/:\d+$/, ''), 'min')}${cella('FC media', fmtNum(an.media, 0), 'bpm')}${cella('FC max', an.max, 'bpm')}</div>
    <div class="stat">${cella('FC min', an.min, 'bpm')}${cella('Kcal attive', an.kcalAtt != null ? fmtNum(an.kcalAtt, 0) : '—')}${cella('Kcal totali', an.kcalTot != null ? fmtNum(an.kcalTot, 0) : '—')}</div>
    <div class="group chart-wrap">${graficoFC(an, a)}</div>
    ${zone}
    <div class="footnote">${a.salute.workout ? `Allenamento Watch: ${esc(a.salute.workout.tipo)}, ${fmtTime(a.salute.workout.da)}–${fmtTime(a.salute.workout.a)}. ` : ''}${plur(an.fc.length, 'campione', 'campioni')} di frequenza cardiaca tra ${hhmm(an.da)} e ${hhmm(an.a)}.</div>
    ${azioni}`;
}
const navRowSemplice = (titolo, s) => `<button class="list-item" data-act="go" data-s="${s}"><div class="grow title">${titolo}</div>${CHEV}</button>`;

// Importazione: con un allenamento indicato si abbina a quello; altrimenti a tutti quelli conclusi che si sovrappongono ai dati.
async function importaSalute(testo, aId) {
  const d = parseFileSalute(testo);
  if (!d.fc.length) return toast('Nel file non ci sono dati di frequenza cardiaca');
  const candidati = aId ? [S.allenamenti.get(aId)] : conclusi();
  const ops = [], abbinati = [];
  for (const a of candidati) {
    if (!a) continue;
    const w = finestra({ ...a, salute: aId ? a.salute : null }), margine = 2 * 3600;
    const dentro = d.fc.filter(([t]) => t >= w.da && t <= w.a).length;
    if (dentro < (aId ? 1 : 5)) continue;
    const taglia = arr => arr.filter(([t]) => t >= w.da - margine && t <= w.a + margine);
    const salute = { importato: adesso(), da: aId && a.salute?.da || null, a: aId && a.salute?.a || null, fc: taglia(d.fc), kcal: taglia(d.kcal), rip: taglia(d.rip) };
    ops.push(['put', 'allenamenti', { ...a, salute }]); abbinati.push(a);
  }
  if (!ops.length) {
    const t0 = d.fc[0][0], t1 = d.fc[d.fc.length - 1][0], g = t => new Date(t * 1000).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return toast(`Nessun allenamento tra ${g(t0)} e ${g(t1)}`);
  }
  await write(ops);
  toast(abbinati.length === 1 ? `Dati Apple Watch abbinati a ${nomeAllenamento(abbinati[0])}` : `Dati abbinati a ${abbinati.length} allenamenti`);
  if (abbinati.length === 1 && !aId) go('workoutDetail', { id: abbinati[0].id }); else render();
}
function chiediOra(msg, sec) {
  const v = prompt(msg, hhmm(sec)); if (v == null) return undefined;
  const m = v.trim().match(/^(\d{1,2})[:.,](\d{2})$/); if (!m || +m[1] > 23 || +m[2] > 59) { toast('Orario non valido (es. 9:30)'); return null; }
  const d = new Date(sec * 1000); d.setHours(+m[1], +m[2], 0, 0); return d.toISOString();
}
Object.assign(ACTIONS, {
  saluteMenu(d) { NAV.saluteId = d.id || null;
    openSheet('Dati Apple Watch', [['Scegli il file', 'saluteFile'], ['Incolla dagli appunti', 'saluteIncolla']]); },
  saluteFile() { $('#sheet').hidden = true; $('#saluteInput').click(); },
  async saluteIncolla() {
    $('#sheet').hidden = true;
    let t = ''; try { t = await navigator.clipboard.readText(); } catch (e) { return toast('Non riesco a leggere gli appunti'); }
    await importaSalute(t, NAV.saluteId);
  },
  async saluteOrari(d) {
    const a = S.allenamenti.get(d.id), w = finestra(a);
    const da = chiediOra('Inizio allenamento (ore:minuti)', w.da); if (!da) return;
    const fine = chiediOra('Fine allenamento (ore:minuti)', w.a); if (!fine) return;
    if (new Date(fine) <= new Date(da)) return toast('La fine deve essere dopo l\'inizio');
    await put('allenamenti', { ...a, salute: { ...a.salute, da, a: fine } }); render();
  },
  async saluteRimuovi(d) {
    if (!confirm('Rimuovere i dati Apple Watch da questo allenamento?')) return;
    const { salute, ...resto } = S.allenamenti.get(d.id); await put('allenamenti', resto); render();
  },
  async setEta() {
    const r = prompt('Età (anni)', S.meta.eta ?? ''); if (r == null) return;
    if (r.trim() === '') { await setMeta('eta', null); return render(); }
    const v = parseNum(r); if (v == null || v < 10 || v > 100) return toast('Età non valida');
    await setMeta('eta', Math.round(v)); render();
  },
  async setFcMax() {
    const r = prompt('FC massima (bpm). Lascia vuoto per stimarla dall\'età.', S.meta.fcMax ?? ''); if (r == null) return;
    if (r.trim() === '') { await setMeta('fcMax', null); return render(); }
    const v = parseNum(r); if (v == null || v < 120 || v > 230) return toast('Valore non valido');
    await setMeta('fcMax', Math.round(v)); render();
  },
});
$('#saluteInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f) await importaFileSalute(f, NAV.saluteId);
});

// ---------- Apple Watch: esportazione completa di Salute (export.zip / esportazione.xml) ----------
// Il file può superare 1 GB: lo zip viene letto dal fondo (directory centrale), poi il solo XML principale
// viene decompresso e analizzato a blocchi, riga per riga, tenendo solo i campioni vicini agli allenamenti.
async function trovaXmlNelloZip(file) {
  const n = Math.min(file.size, 65557);
  const eo = new DataView(await file.slice(file.size - n).arrayBuffer());
  let p = -1;
  for (let i = n - 22; i >= 0; i--) if (eo.getUint32(i, true) === 0x06054b50) { p = i; break; }
  if (p < 0) return null;
  let cdSize = eo.getUint32(p + 12, true), cdOff = eo.getUint32(p + 16, true);
  if ((cdOff === 0xFFFFFFFF || cdSize === 0xFFFFFFFF) && p >= 20 && eo.getUint32(p - 20, true) === 0x07064b50) { // ZIP64
    const z = Number(eo.getBigUint64(p - 12, true)), d = new DataView(await file.slice(z, z + 56).arrayBuffer());
    cdSize = Number(d.getBigUint64(40, true)); cdOff = Number(d.getBigUint64(48, true));
  }
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer()), dec = new TextDecoder();
  let i = 0, best = null;
  while (i + 46 <= cd.byteLength && cd.getUint32(i, true) === 0x02014b50) {
    const metodo = cd.getUint16(i + 10, true), nl = cd.getUint16(i + 28, true), xl = cd.getUint16(i + 30, true), cl = cd.getUint16(i + 32, true);
    let comp = cd.getUint32(i + 20, true), unc = cd.getUint32(i + 24, true), off = cd.getUint32(i + 42, true);
    const nome = dec.decode(new Uint8Array(cd.buffer, i + 46, nl));
    for (let x = i + 46 + nl; x + 4 <= i + 46 + nl + xl;) {
      const id = cd.getUint16(x, true), sz = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (unc === 0xFFFFFFFF) { unc = Number(cd.getBigUint64(q, true)); q += 8; }
        if (comp === 0xFFFFFFFF) { comp = Number(cd.getBigUint64(q, true)); q += 8; }
        if (off === 0xFFFFFFFF) off = Number(cd.getBigUint64(q, true));
      }
      x += 4 + sz;
    }
    const base = nome.split('/').pop();
    if (/\.xml$/i.test(base) && !/cda/i.test(base) && !base.startsWith('._') && (!best || unc > best.unc)) best = { nome, metodo, comp, unc, off };
    i += 46 + nl + xl + cl;
  }
  return best;
}
async function apriXml(file) {
  const h = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(h[0] === 0x50 && h[1] === 0x4b && h[2] === 3 && h[3] === 4)) return { stream: file.stream(), totale: file.size };
  const e = await trovaXmlNelloZip(file);
  if (!e) throw new Error('Nello zip non trovo il file esportazione.xml');
  const lh = new DataView(await file.slice(e.off, e.off + 30).arrayBuffer());
  if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('Zip non leggibile');
  const start = e.off + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  const stream = file.slice(start, start + e.comp).stream();
  if (e.metodo === 0) return { stream, totale: e.comp };
  if (e.metodo !== 8) throw new Error('Compressione dello zip non supportata');
  if (typeof DecompressionStream === 'undefined') throw new Error('Questo iOS non sa decomprimere: apri lo zip in File e carica esportazione.xml');
  return { stream, totale: e.comp, deflate: true };
}
// "2026-12-22 09:12:05 +0100" → secondi Unix
function dataExport(s) {
  if (!s || s.length < 19) return null;
  const t = Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16), +s.slice(17, 19)) / 1000;
  const z = s.slice(20).trim(), oz = /^[+-]\d{4}$/.test(z) ? (z[0] === '-' ? -1 : 1) * (+z.slice(1, 3) * 60 + +z.slice(3, 5)) : -new Date(t * 1000).getTimezoneOffset();
  return t - oz * 60;
}
const attrXml = (l, k) => { const i = l.indexOf(` ${k}="`); if (i < 0) return null; const s = i + k.length + 3; return l.slice(s, l.indexOf('"', s)); };
const TIPI_WATCH = { TraditionalStrengthTraining: 'Forza tradizionale', FunctionalStrengthTraining: 'Forza funzionale', HighIntensityIntervalTraining: 'HIIT',
  CoreTraining: 'Core', CrossTraining: 'Cross training', Other: 'Altro', Walking: 'Camminata', Running: 'Corsa', Cycling: 'Ciclismo', Elliptical: 'Ellittica', Rowing: 'Vogatore' };
async function leggiEsportazione(file, targets, avanz) {
  const { stream, totale, deflate } = await apriXml(file);
  let letti = 0;
  const conta = new TransformStream({ transform(c, ctl) { letti += c.byteLength; ctl.enqueue(c); } });
  let s = stream.pipeThrough(conta);
  if (deflate) s = s.pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = s.pipeThrough(new TextDecoderStream()).getReader();
  const M = 2 * 3600, out = new Map(targets.map(w => [w.id, { fc: [], kcal: [], rip: [], workouts: [] }]));
  const giorni = new Set();
  for (const w of targets) for (let t = w.da - M - DAY / 1000; t <= w.a + M + DAY / 1000; t += 3600) giorni.add(dayKey(t * 1000));
  const vicini = t => targets.filter(w => t >= w.da - M && t <= w.a + M);
  let resto = '', cur = null, righe = 0, ultimo = 0, nRecord = 0;
  const riga = l => {
    const r = l.indexOf('<Record ');
    if (r >= 0) {
      nRecord++;
      const k = l.indexOf('HKQuantityTypeIdentifier', r); if (k < 0) return;
      const q = k + 24, tipo = l.startsWith('HeartRate"', q) ? 'fc' : l.startsWith('ActiveEnergyBurned"', q) ? 'kcal' : l.startsWith('BasalEnergyBurned"', q) ? 'rip' : null;
      if (!tipo) return;
      const sd = attrXml(l, 'startDate'); if (!sd || !giorni.has(sd.slice(0, 10))) return;
      const t = dataExport(sd), ws = vicini(t); if (!ws.length) return;
      let v = parseFloat(attrXml(l, 'value')); if (!isFinite(v)) return;
      if (tipo !== 'fc' && attrXml(l, 'unit') === 'kJ') v /= 4.184;
      ws.forEach(w => out.get(w.id)[tipo].push([t, tipo === 'fc' ? Math.round(v) : v]));
      return;
    }
    if (l.indexOf('<Workout ') >= 0) {
      cur = null;
      const sd = attrXml(l, 'startDate'), ed = attrXml(l, 'endDate'); if (!sd || !ed) return;
      const da = dataExport(sd), a = dataExport(ed), ws = targets.filter(w => da < w.a + 1800 && a > w.da - 1800);
      if (!ws.length) return;
      const tipo = (attrXml(l, 'workoutActivityType') || '').replace('HKWorkoutActivityType', '');
      const kc = attrXml(l, 'totalEnergyBurned');
      cur = { tipo: TIPI_WATCH[tipo] || tipo, da, a, kcal: kc != null ? parseFloat(kc) : null };
      ws.forEach(w => out.get(w.id).workouts.push(cur));
      if (l.includes('/>')) cur = null;
      return;
    }
    if (cur && l.indexOf('<WorkoutStatistics') >= 0 && l.includes('ActiveEnergyBurned"')) { const v = parseFloat(attrXml(l, 'sum')); if (isFinite(v)) cur.kcal = attrXml(l, 'unit') === 'kJ' ? v / 4.184 : v; }
    else if (cur && l.indexOf('</Workout>') >= 0) cur = null;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const parti = (resto + value).split('\n'); resto = parti.pop();
    for (const l of parti) riga(l);
    righe += parti.length;
    const ora = Date.now(); if (avanz && ora - ultimo > 250) { ultimo = ora; avanz(Math.min(99, Math.round(letti / totale * 100))); }
  }
  if (resto) riga(resto);
  if (!nRecord) throw new Error('Il file non sembra un\'esportazione di Salute');
  for (const d of out.values()) for (const k of ['fc', 'kcal', 'rip']) d[k].sort((x, y) => x[0] - y[0]);
  return out;
}
function progresso(testo) {
  let el = $('#progress');
  if (testo == null) { el?.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'progress'; document.body.appendChild(el); }
  el.innerHTML = `<div class="pbox"><div class="spin"></div><div>${testo}</div></div>`;
}
async function importaEsportazione(file, aId) {
  const lista = aId ? [S.allenamenti.get(aId)].filter(Boolean) : conclusi().filter(a => !a.salute);
  if (!lista.length) return toast('Nessun allenamento da abbinare');
  const targets = lista.map(a => ({ id: a.id, ...finestra({ ...a, salute: null }) }));
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { /* ignora */ }
  const t0 = Date.now();
  progresso('Lettura dell\'esportazione di Salute…');
  let dati;
  try { dati = await leggiEsportazione(file, targets, p => progresso(`Lettura dell'esportazione di Salute… ${p}%<br><small>Tieni l'app aperta</small>`)); }
  catch (e) { progresso(null); lock?.release?.(); return toast(e.message || 'File non leggibile'); }
  progresso(null); lock?.release?.();
  const ops = [], abbinati = [];
  for (const a of lista) {
    const d = dati.get(a.id), w = targets.find(x => x.id === a.id);
    // Allenamento del Watch che si sovrappone di più: i suoi orari diventano la finestra di analisi
    const sov = x => Math.min(x.a, w.a) - Math.max(x.da, w.da);
    const wk = d.workouts.sort((x, y) => sov(y) - sov(x))[0] || null;
    const fin = wk ? { da: wk.da, a: wk.a } : w;
    const nFc = d.fc.filter(([t]) => t >= fin.da && t <= fin.a).length;
    if (!nFc || (!wk && !aId && nFc < 30)) continue; // senza allenamento del Watch servono campioni fitti, non le sole letture di fondo
    const iso = s => new Date(s * 1000).toISOString();
    ops.push(['put', 'allenamenti', { ...a, salute: { importato: adesso(), fonte: 'esportazione', da: wk ? iso(wk.da) : null, a: wk ? iso(wk.a) : null,
      workout: wk ? { tipo: wk.tipo, da: iso(wk.da), a: iso(wk.a), kcal: wk.kcal } : null, fc: d.fc, kcal: d.kcal, rip: d.rip } }]);
    abbinati.push(a);
  }
  const sec = Math.round((Date.now() - t0) / 1000);
  if (!ops.length) return toast(`Nessun dato del Watch negli orari degli allenamenti (letto in ${sec} s)`);
  await write(ops);
  toast(abbinati.length === 1 ? `Dati Apple Watch abbinati a ${nomeAllenamento(abbinati[0])} (${sec} s)` : `Dati abbinati a ${abbinati.length} allenamenti (${sec} s)`);
  if (abbinati.length === 1 && !aId) go('workoutDetail', { id: abbinati[0].id }); else render();
}
async function importaFileSalute(f, aId) {
  const h = new TextDecoder().decode(await f.slice(0, 400).arrayBuffer());
  if (h.startsWith('PK') || (h.includes('<?xml') && /HealthData|<!DOCTYPE/i.test(h)) || /\.(zip|xml)$/i.test(f.name)) return importaEsportazione(f, aId);
  return importaSalute(await f.text(), aId);
}

SCREENS.guidaSalute = () => {
  topbar('Dati Apple Watch');
  const passo = (n, html) => `<div class="step"><span class="stepn">${n}</span><div>${html}</div></div>`;
  return `<h2>Esportazione di Salute</h2><div class="group guide">
    ${passo(1, 'Apri <b>Salute</b>, tocca la tua foto in alto a destra e poi <b>Esporta tutti i dati sanitari</b>. Aspetta che finisca: può volerci qualche minuto.')}
    ${passo(2, 'Scegli <b>Salva in File</b>. Il file si chiama <b>esportazione.zip</b> (o export.zip). Non serve aprirlo.')}
    ${passo(3, 'In Palestra vai in <b>Storico</b> e tocca <b>Carica dati Apple Watch</b> → <b>Scegli il file</b>. L\'app abbina da sola i dati agli allenamenti che non li hanno ancora. Per un solo allenamento, aprilo e carica il file da lì.')}
    ${passo(4, 'Tieni l\'app aperta finché la lettura non è finita: il file contiene tutto lo storico e può pesare centinaia di MB.')}
  </div>
  <div class="footnote">Se l'app non riesce a leggere lo zip, aprilo in File (si estrae da solo) e carica <b>esportazione.xml</b>. Sono accettati anche i file prodotti da un Comando Rapido con le sezioni #FC_ORE, #FC_VALORI, #KCAL_ORE, #KCAL_VALORI.</div>`;
};

// ---------- Avvio ----------
(async function init() {
  try {
    S.db = await openDB(); await loadAll();
  } catch (err) {
    $('#view').innerHTML = `<div class="empty">Impossibile aprire il database locale.<br>${esc(err?.message)}</div>`; return;
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  try { const n = JSON.parse(localStorage.getItem('nav')); if (n?.tab && Array.isArray(n.stack)) Object.assign(NAV, n); } catch (e) { /* ignora */ }
  if (!TABS.includes(NAV.tab)) { NAV.tab = 'oggi'; NAV.stack = []; }
  if (serveMigrazione()) { if (S.allenamenti.size) NAV.migrazione = true; else await migra(); }
  if (NAV.tab === 'oggi' && NAV.stack[0]?.s === 'oggi' && allenamentoInCorso()) NAV.stack = [rootFor('oggi')];
  render();
  if ('serviceWorker' in navigator) {
    // Quando arriva una nuova versione dell'app, ricarica una volta per usarla subito.
    const avevaController = !!navigator.serviceWorker.controller;
    let ricaricato = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!avevaController || ricaricato) return;
      ricaricato = true; location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
})();

window.__palestra = { S, write, prossimo, parseFileSalute, buildCSV, buildBackup, ripristina, statsSerie, e1rm, ultimaVolta, recordDi, kgEff }; // per i test
