import * as L from './logic.js';
import * as DB from './db.js';

const $ = (s) => document.querySelector(s);
const euro = L.formatEuro;
const now = () => Date.now();
const today = () => L.toISODate(new Date());

/** Crea un elemento. I testi sono sempre inseriti come testo, mai come HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') continue;
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  if (props.value != null) el.value = props.value;
  return el;
}

let data = { accounts: [], categories: [], transactions: [], recurring: [], meta: {} };
let tab = 'riepilogo';
let month = today().slice(0, 7);
let lastDay = today();
let waitingWorker = null;

/* ---------- Dati ---------- */

async function reload() { data = await DB.loadAll(); if (data.meta.plan) data.meta.plan = L.upgradePlan(data.meta.plan); }
async function commit(changes) {
  await DB.save({ ...changes, meta: { ...changes.meta, lastChangeAt: now() } });
  await reload();
  render();
}
async function setMeta(meta) { await DB.save({ meta }); Object.assign(data.meta, meta); render(); }
const byId = (list, id) => list.find((x) => x.id === id);
const sortedAccounts = () => [...data.accounts].sort((a, b) => a.createdAt - b.createdAt);
const sortedCategories = () => [...data.categories].sort((a, b) => a.order - b.order);
const accIcon = (a) => L.ACCOUNT_TYPES[a.type].icon;

/* ---------- Messaggi ---------- */

let toastTimer;
function toast(text, action, fn) {
  const t = $('#toast');
  t.replaceChildren(h('span', {}, text), action ? h('button', { onclick: () => { t.classList.remove('on'); guard(fn); } }, action) : '');
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), action ? 7000 : 2500);
}
async function guard(fn) {
  try { await fn(); } catch (e) {
    console.error(e);
    await ask('Operazione non riuscita', e?.name === 'QuotaExceededError'
      ? 'Lo spazio sul telefono è esaurito. Libera spazio e riprova.'
      : 'I dati già salvati non sono stati modificati. Chiudi e riapri l’app, poi riprova.', 'Ho capito', null);
  }
}
/** Finestra di conferma: restituisce true/false. */
function ask(title, text, yes, no = 'Annulla') {
  return new Promise((resolve) => {
    let ok = false;
    const d = h('dialog', { cls: 'ask', onclose: () => { d.remove(); resolve(ok); } },
      h('b', {}, title), h('p', {}, text),
      h('div', { cls: 'actions' },
        no && h('button', { cls: 'btn', onclick: () => d.close() }, no),
        h('button', { cls: 'btn main', onclick: () => { ok = true; d.close(); } }, yes)));
    document.body.append(d);
    d.showModal();
  });
}

/* ---------- Pezzi riutilizzati ---------- */

function sheet(title, extra, content, onsubmit) {
  const error = h('div', { cls: 'error', role: 'alert' });
  let busy = false;
  const d = h('dialog', { cls: 'sheet', onclose: () => d.remove() },
    h('form', { novalidate: true, oninput: () => { error.textContent = ''; }, onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true; error.textContent = '';
      try {
        const msg = await onsubmit();
        if (msg) error.textContent = msg; else d.close();
      } catch (err) { console.error(err); error.textContent = 'Salvataggio non riuscito. Riprova.'; }
      busy = false;
    } },
    h('div', { cls: 'bar' }, h('button', { type: 'button', onclick: () => d.close() }, 'Annulla'),
      h('b', {}, title), extra ? extra(() => d.close()) : h('span', { cls: 'ico' })),
    ...content(error)));
  document.body.append(d);
  d.showModal();
  return d;
}
const segmented = (options, current, onpick, label) => {
  const el = h('div', { cls: 'seg', role: 'group', 'aria-label': label });
  const draw = (cur) => el.replaceChildren(...options.map(([v, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(v === cur), onclick: () => { draw(v); onpick(v); } }, text)));
  draw(current);
  return el;
};
const select = (label, items, value, onpick) => h('label', { cls: 'field' }, h('span', {}, label),
  h('select', { cls: 'input', 'aria-label': label, value, onchange: (e) => onpick(e.target.value) },
    items.map(([v, text]) => h('option', { value: v, ...(v === value && { selected: true }) }, text))
      .map((o, i) => { o.value = items[i][0]; return o; })));
function dateField(value, onpick, label = 'Data', max = today()) {
  const text = h('span', { cls: 'num' }, L.formatDate(value));
  return h('div', { cls: 'field' }, h('span', {}, label), h('div', { cls: 'date' }, text,
    h('input', { type: 'date', 'aria-label': label, max, value,
      onclick: (e) => { try { e.target.showPicker(); } catch { /* si apre da solo */ } },
      onchange: (e) => { if (!e.target.value) e.target.value = value; value = e.target.value; text.textContent = L.formatDate(value); onpick(value); } })));
}

/* ---------- Nuovo movimento ---------- */

/** old: movimento da modificare. plan: ricorrente da confermare, con i dati già compilati. */
function openTransaction(old, plan) {
  const m = data.meta;
  const src = old || plan;
  const usable = (a) => !a.archived || a.id === src?.accountId || a.id === src?.toAccountId;
  const accounts = sortedAccounts().filter(usable);
  const first = byId(accounts, m.lastAccountId)?.id || accounts[0].id;
  const t = old ? { ...old } : {
    id: crypto.randomUUID(), type: 'spesa', date: today(), accountId: first, toAccountId: null, categoryId: null, note: '', createdAt: now(),
    ...(plan && plannedFields(plan)),
  };
  const amount = h('input', { inputmode: 'none', autocomplete: 'off', placeholder: '0,00', 'aria-label': 'Importo in euro', autofocus: true,
    value: src ? L.centsToInput(src.amountCents) : '',
    oninput: (e) => { e.target.value = e.target.value.replace('.', ',').replace(/[^\d,]/g, ''); fit(); } });
  const fit = () => { amount.style.width = `${Math.max(4, amount.value.length) + 0.3}ch`; };
  fit();
  const note = h('input', { cls: 'input note', placeholder: 'Nota (facoltativa)', 'aria-label': 'Nota', maxlength: 200,
    enterkeyhint: 'done', autocomplete: 'off', value: t.note });
  const body = h('div');
  let fresh = Boolean(src); // in modifica, il primo tasto sostituisce l'importo

  const drawBody = () => {
    const options = accounts.map((a) => [a.id, `${accIcon(a)} ${a.name}`]);
    const pickAccount = (label, key) => select(label, options, t[key], (v) => { t[key] = v; });
    const date = dateField(t.date, (v) => { t.date = v; });
    if (t.type === 'trasferimento') {
      if (!t.toAccountId || t.toAccountId === t.accountId) t.toAccountId = accounts.find((a) => a.id !== t.accountId)?.id;
      body.replaceChildren(
        h('div', { cls: 'two' }, pickAccount('Da', 'accountId'), pickAccount('A', 'toAccountId')), date,
        h('p', { cls: 'small muted field' }, 'Per ricaricare la prepagata o prelevare contanti. Non conta come spesa: registra a parte l’eventuale commissione.'));
      return;
    }
    const cats = h('div', { cls: 'cats', role: 'group', 'aria-label': 'Categoria' });
    const drawCats = () => cats.replaceChildren(...sortedCategories()
      .filter((c) => c.kind === t.type && (!c.archived || c.id === src?.categoryId))
      .map((c) => h('button', { type: 'button', 'aria-pressed': String(c.id === t.categoryId),
        onclick: () => { t.categoryId = c.id; drawCats(); } }, h('span', {}, c.icon), c.name)));
    drawCats();
    body.replaceChildren(h('div', { cls: 'two compact' }, pickAccount('Conto', 'accountId'), date), cats);
  };
  drawBody();

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'back'];
  sheet(old ? 'Modifica' : plan ? 'Conferma' : 'Nuovo movimento',
    old && ((close) => h('button', { type: 'button', cls: 'bad', onclick: () => guard(async () => {
      close();
      await commit({ del: { transactions: [old.id] } });
      toast('Movimento eliminato', 'Annulla', () => {
        // Nel frattempo conto o categoria potrebbero essere stati eliminati
        if (L.validateTransaction(old, data.accounts, data.categories)) return toast('Non si può annullare: conto o categoria non esistono più');
        return commit({ put: { transactions: [old] } });
      });
    }) }, 'Elimina')),
    (error) => [
      segmented([['spesa', 'Spesa'], ['entrata', 'Entrata'], ['trasferimento', 'Trasferim.']], t.type,
        (v) => { t.type = v; error.textContent = ''; drawBody(); }, 'Tipo di movimento'),
      h('label', { cls: 'amount' }, amount, '€'),
      h('div', { cls: 'scroll' }, body, h('div', { cls: 'field' }, note)),
      error,
      h('div', { cls: 'pad' }, keys.map((k) => h('button', { type: 'button', 'aria-label': k === 'back' ? 'Cancella cifra' : k === ',' ? 'Virgola' : k,
        onclick: () => { amount.value = L.pressKey(fresh && k !== 'back' ? '' : amount.value, k); fresh = false; fit(); } }, k === 'back' ? '⌫' : k))),
      h('button', { cls: 'btn main' }, 'Salva'),
    ],
    async () => {
      const transfer = t.type === 'trasferimento';
      const item = { ...t, amountCents: L.parseEuro(amount.value) ?? 0, note: note.value.trim(), updatedAt: now(),
        categoryId: transfer ? null : t.categoryId, toAccountId: transfer ? t.toAccountId : null };
      delete item.fromFund; delete item.toFund; // spunte delle versioni 2.0 e 2.1
      if (item.type === 'entrata' && item.accountId === data.meta.plan?.fundAccountId && item.categoryId === data.meta.plan.baseCategoryId) return 'L’entrata fissa non va sul conto del fondo: scegli l’altro conto.';
      const err = L.validateTransaction(item, data.accounts, data.categories, today());
      if (err) return err;
      month = item.date.slice(0, 7);
      await commit({ put: { transactions: [item], ...(plan && { recurring: [L.advance(plan)] }) },
        meta: src || item.accountId === data.meta.plan?.fundAccountId ? {} : { lastAccountId: item.accountId } });
      const what = { spesa: 'Spesa', entrata: 'Entrata', trasferimento: 'Trasferimento' }[item.type];
      toast(`${what} di ${euro(item.amountCents)} ${old ? 'aggiornat' : 'salvat'}${transfer ? 'o' : 'a'}${freeText(item)}`);
      return null;
    });
}

/* ---------- Conti ---------- */

function balanceInput(cents) {
  const input = h('input', { cls: 'input num', inputmode: 'decimal', placeholder: '0,00', autocomplete: 'off', value: cents ? L.centsToInput(cents) : '' });
  const neg = h('input', { type: 'checkbox' });
  neg.checked = cents < 0;
  return {
    input,
    check: h('label', { cls: 'check small' }, neg, 'Il saldo è negativo'),
    read: () => {
      const v = input.value.trim() === '' ? 0 : L.parseEuro(input.value);
      return v === null ? null : neg.checked && v ? -Math.abs(v) : v;
    },
  };
}

function openAccount(old) {
  let type = old?.type || 'corrente';
  const name = h('input', { cls: 'input', maxlength: 40, autocomplete: 'off', value: old?.name || '' });
  const bal = balanceInput(old?.initialCents || 0);
  const touches = (t) => t.accountId === old.id || t.toAccountId === old.id;
  const used = old && (data.transactions.some(touches) || data.recurring.some(touches));
  const planned = old && data.recurring.some((r) => L.isActive(r) && touches(r));
  const isFund = old && data.meta.plan?.fundAccountId === old.id;
  const balance = old && L.accountBalances(data.accounts, data.transactions).get(old.id);
  const canHide = old && (old.archived || (balance === 0 && !planned && !isFund && data.accounts.filter((a) => !a.archived).length > 1));
  const lastOne = old && data.accounts.filter((a) => !a.archived && a.id !== old.id).length === 0;
  const secondary = (text, fn) => (close) => h('button', { type: 'button', cls: 'btn', onclick: () => guard(async () => { if (await fn() !== false) close(); }) }, text);
  let closeSheet = () => {};
  const d = sheet(old ? 'Modifica conto' : 'Nuovo conto', null, (error) => [
    h('div', { cls: 'scroll' },
      h('label', { cls: 'field' }, h('span', {}, 'Nome'), name),
      select('Tipo', Object.entries(L.ACCOUNT_TYPES).map(([k, v]) => [k, `${v.icon} ${v.label}`]), type, (v) => { type = v; }),
      h('label', { cls: 'field' }, h('span', {}, 'Saldo iniziale (prima dei movimenti registrati)'), bal.input), bal.check,
      old && h('p', { cls: 'small muted field' }, `Saldo attuale: ${euro(balance)}. Cambiando il saldo iniziale, cambia della stessa cifra.`),
      canHide && secondary(old.archived ? 'Riattiva conto' : 'Archivia conto', () => commit({ put: { accounts: [{ ...old, archived: !old.archived }] } }))(() => closeSheet()),
      old && !used && !lastOne && !isFund && secondary('Elimina conto', async () => {
        if (!await ask('Eliminare il conto?', `“${old.name}” non ha movimenti.`, 'Elimina')) return false;
        return commit({ del: { accounts: [old.id] } });
      })(() => closeSheet()),
      isFund && h('p', { cls: 'small muted field' }, '✈️ Qui tieni il tuo fondo. Per cambiarlo: Budget → Modifica il piano.'),
      planned && h('p', { cls: 'small muted field' }, 'Un movimento ricorrente usa questo conto: per archiviarlo, prima sospendi o modifica il ricorrente.'),
      old && !old.archived && balance !== 0 && h('p', { cls: 'small muted field' }, 'Per archiviarlo, porta prima il saldo a zero con un trasferimento.')),
    error, h('button', { cls: 'btn main' }, 'Salva'),
  ], async () => {
    if (!name.value.trim()) return 'Scrivi un nome per il conto.';
    const initialCents = bal.read();
    if (initialCents === null) return 'Importo non valido. Esempio: 1.234,56';
    await commit({ put: { accounts: [{ id: crypto.randomUUID(), createdAt: now(), archived: false, ...old, name: name.value.trim(), type, initialCents }] } });
    toast('Conto salvato');
    return null;
  });
  closeSheet = () => d.close();
}

/* ---------- Ricorrenti ---------- */

const plannedFields = (r) => ({ type: r.type, amountCents: r.amountCents, date: r.nextDate, accountId: r.accountId,
  toAccountId: r.toAccountId, categoryId: r.categoryId, note: L.plannedNote(r), recurringId: r.id });
const recIcon = (r) => (r.type === 'trasferimento' ? '🔄' : byId(data.categories, r.categoryId).icon);
const signed = (r) => (r.type === 'trasferimento' ? euro(r.amountCents) : euro(r.type === 'spesa' ? -r.amountCents : r.amountCents, { plus: true }));

let settling = false;
/** Conferma (o salta) la scadenza e passa alla successiva: le due modifiche vengono salvate insieme. */
async function settle(rec, confirm) {
  // Un doppio tocco non deve registrare due volte la stessa scadenza
  if (settling || byId(data.recurring, rec.id)?.nextDate !== rec.nextDate) return;
  settling = true;
  try {
    const next = L.advance(rec);
    const item = { id: crypto.randomUUID(), ...plannedFields(rec), createdAt: now(), updatedAt: now() };
    await commit({ put: { recurring: [next], ...(confirm && { transactions: [item] }) } });
    const last = L.isFinished(next) ? '. Era l’ultima rata' : '';
    toast(`${L.plannedNote(rec)}: ${confirm ? 'registrato' : 'scadenza saltata'}${last}`, 'Annulla', () => {
      const cur = byId(data.recurring, rec.id);
      if (!cur || cur.nextDate !== next.nextDate || cur.freq !== next.freq || cur.total !== next.total || cur.done !== next.done) return toast('Non si può annullare: il ricorrente è cambiato');
      return commit({ put: { recurring: [{ ...cur, nextDate: rec.nextDate, day: rec.day, ...(rec.total && { done: rec.done }) }] }, del: confirm ? { transactions: [item.id] } : {} });
    });
  } finally { settling = false; }
}

function dueCard() {
  const due = L.dueRecurring(data.recurring, today());
  if (!due.length) return null;
  return h('div', { cls: 'card' }, h('b', {}, `Da confermare (${due.length})`),
    due.map(({ rec, more }) => h('div', { cls: 'due' },
      h('div', { cls: 'top' }, h('span', { cls: 'name' }, `${recIcon(rec)} ${rec.note}`), h('b', { cls: `num ${rec.type === 'entrata' ? 'in' : ''}` }, signed(rec))),
      h('div', { cls: 'small muted' }, `${L.formatDate(rec.nextDate)} · ${rec.total ? `${L.installmentLabel(rec)} · ` : ''}${byId(data.accounts, rec.accountId).name}`,
        more > 0 && ` · poi ${more === 1 ? 'un’altra scadenza arretrata' : `altre ${more} scadenze arretrate`}`),
      h('div', { cls: 'actions' },
        h('button', { cls: 'btn', 'aria-label': `Salta ${rec.note}`, onclick: () => guard(() => settle(rec, false)) }, 'Salta'),
        h('button', { cls: 'btn', 'aria-label': `Modifica ${rec.note}`, onclick: () => openTransaction(null, rec) }, 'Modifica'),
        h('button', { cls: 'btn main', 'aria-label': `Conferma ${rec.note}`, onclick: () => guard(() => settle(rec, true)) }, 'Conferma')))));
}

function tomorrowCard() {
  const list = L.dueOn(data.recurring, L.addDays(today(), 1));
  if (!list.length) return null;
  return h('div', { cls: 'card' }, h('b', {}, 'In arrivo domani'), list.map((r) => h('div', { cls: 'planrow' },
    h('span', { cls: 'name' }, `${recIcon(r)} ${L.plannedNote(r)}`), h('span', { cls: `num ${r.type === 'entrata' ? 'in' : ''}` }, signed(r)))));
}

function openRecurring(old) {
  const accounts = sortedAccounts().filter((a) => !a.archived || a.id === old?.accountId || a.id === old?.toAccountId);
  const r = old ? { ...old } : { id: crypto.randomUUID(), type: 'spesa', note: '', freq: 'mensile', nextDate: today(), day: null,
    accountId: accounts[0].id, toAccountId: null, categoryId: '', paused: false, createdAt: now() };
  const name = h('input', { cls: 'input', maxlength: 60, autocomplete: 'off', placeholder: 'Es. Affitto', value: r.note });
  const amount = h('input', { cls: 'input num', inputmode: 'decimal', autocomplete: 'off', placeholder: '0,00', value: old ? L.centsToInput(old.amountCents) : '' });
  const finished = old && L.isFinished(old);
  const whole = (label, v) => h('input', { cls: 'input num', inputmode: 'numeric', autocomplete: 'off', maxlength: 3, 'aria-label': label, value: String(v), oninput: () => drawPlan() });
  const total = whole('Numero di rate', old?.total || 3), done = whole('Già pagate', old?.total ? old.done : 0);
  const count = (i) => (/^\d+$/.test(i.value.trim()) ? Number(i.value) : NaN);
  let limited = Boolean(old?.total);
  const amountLabel = h('span'), planNote = h('p', { cls: 'small muted field', role: 'status' });
  const planBox = h('div', {}, h('div', { cls: 'two' }, h('label', { cls: 'field' }, h('span', {}, 'Numero di rate'), total),
    h('label', { cls: 'field' }, h('span', {}, 'Già pagate'), done)), planNote);
  function drawPlan() {
    planBox.hidden = !limited;
    amountLabel.textContent = limited ? 'Importo di ogni rata in euro' : 'Importo in euro';
    const n = count(total), k = count(done), c = L.parseEuro(amount.value);
    planNote.textContent = n > k && c > 0 ? `Totale ${euro(n * c)}. ${n - k === 1 ? 'Resta 1 rata' : `Restano ${n - k} rate`}: ${euro((n - k) * c)}.` : '';
  }
  amount.addEventListener('input', drawPlan);
  drawPlan();
  const body = h('div');
  const draw = () => {
    const options = accounts.map((a) => [a.id, `${accIcon(a)} ${a.name}`]);
    const account = (label, key) => select(label, options, r[key], (v) => { r[key] = v; });
    if (r.type === 'trasferimento') {
      if (!r.toAccountId || r.toAccountId === r.accountId) r.toAccountId = accounts.find((a) => a.id !== r.accountId)?.id;
      body.replaceChildren(h('div', { cls: 'two' }, account('Da', 'accountId'), account('A', 'toAccountId')));
      return;
    }
    const cats = sortedCategories().filter((c) => c.kind === r.type && (!c.archived || c.id === old?.categoryId));
    if (!cats.some((c) => c.id === r.categoryId)) r.categoryId = '';
    body.replaceChildren(account('Conto', 'accountId'),
      select('Categoria', [['', 'Scegli…'], ...cats.map((c) => [c.id, `${c.icon} ${c.name}`])], r.categoryId, (v) => { r.categoryId = v; }));
  };
  draw();
  const secondary = (text, fn) => h('button', { type: 'button', cls: 'btn', onclick: () => guard(async () => { if (await fn() !== false) d.close(); }) }, text);
  const activeAccounts = (x) => [x.accountId, x.type === 'trasferimento' && x.toAccountId].filter(Boolean).every((id) => !byId(data.accounts, id).archived);
  const d = sheet(old ? 'Modifica ricorrente' : 'Nuovo ricorrente', null, (error) => [
    h('div', { cls: 'scroll' },
      segmented([['spesa', 'Spesa'], ['entrata', 'Entrata'], ['trasferimento', 'Trasferim.']], r.type, (v) => { r.type = v; error.textContent = ''; draw(); }, 'Tipo di movimento'),
      h('label', { cls: 'field' }, h('span', {}, 'Descrizione'), name),
      h('label', { cls: 'field' }, amountLabel, amount),
      body,
      h('div', { cls: 'two' },
        select('Si ripete', Object.entries(L.FREQUENCIES).map(([k, v]) => [k, v.label]), r.freq, (v) => { r.freq = v; }),
        dateField(r.nextDate, (v) => { r.nextDate = v; }, 'Prossima scadenza', null)),
      h('div', { cls: 'field' }, h('span', {}, 'Durata'),
        segmented([[false, 'Continuo'], [true, 'A rate']], limited, (v) => { limited = v; error.textContent = ''; drawPlan(); }, 'Durata')), planBox,
      h('p', { cls: 'small muted field' }, old ? 'Le modifiche valgono dalla prossima scadenza. I movimenti già registrati non cambiano.'
        : 'Se questo mese l’hai già registrato, scegli la scadenza successiva.'),
      old && !finished && secondary(old.paused ? 'Riattiva' : 'Sospendi', async () => {
        if (old.paused && !activeAccounts(old)) { error.textContent = 'Il conto è archiviato: riattivalo o scegline un altro e salva.'; return false; }
        await commit({ put: { recurring: [old.paused ? { ...L.skipPast(old, today()), paused: false } : { ...old, paused: true }] } });
        return toast(old.paused ? 'Ricorrente riattivato' : 'Ricorrente sospeso');
      }),
      old && secondary('Elimina', async () => {
        if (!await ask('Eliminare il ricorrente?', `“${old.note}” non verrà più proposto. I movimenti già registrati restano.`, 'Elimina')) return false;
        return commit({ del: { recurring: [old.id] } });
      })),
    error, h('button', { cls: 'btn main' }, 'Salva'),
  ], async () => {
    const transfer = r.type === 'trasferimento';
    const item = { ...r, note: name.value.trim(), amountCents: L.parseEuro(amount.value) ?? 0,
      categoryId: transfer ? null : r.categoryId, toAccountId: transfer ? r.toAccountId : null,
      // Se la data non è stata toccata si conserva il giorno originale (es. il 31, anche se ora scade il 28)
      total: limited ? count(total) : null, done: limited ? count(done) : 0,
      day: old && old.nextDate === r.nextDate ? old.day : Number(r.nextDate.slice(8)) };
    const err = L.validateRecurring(item, data.accounts, data.categories);
    if (err) return err;
    if (limited && item.done >= item.total && !finished) return 'Le rate risultano già tutte pagate.';
    if (L.isActive(item) && !activeAccounts(item)) return 'Il conto è archiviato: scegline un altro.';
    if (item.nextDate !== old?.nextDate && item.nextDate < `${L.addMonths(today().slice(0, 7), -12)}-01`) return 'La scadenza è troppo indietro: al massimo un anno fa.';
    await commit({ put: { recurring: [item] } });
    toast('Ricorrente salvato');
    return null;
  });
}

let planMonth = '', planOpen = false;

/** Somma dei pagamenti ricorrenti di un mese, dal mese in corso ai due anni successivi. */
function planCard() {
  const cur = today().slice(0, 7);
  if (planMonth < cur) planMonth = cur;
  const m = L.recurringMonth(data.recurring, data.transactions, planMonth, today());
  const go = (n) => () => { planMonth = L.addMonths(planMonth, n); render(); };
  const n = m.items.length;
  return h('div', { cls: 'card plan' },
    h('div', { cls: 'month' }, h('button', { 'aria-label': 'Mese precedente', disabled: planMonth <= cur, onclick: go(-1) }, '‹'),
      h('b', {}, L.monthLabel(planMonth)), h('button', { 'aria-label': 'Mese successivo', disabled: planMonth >= L.addMonths(cur, 24), onclick: go(1) }, '›')),
    h('div', { cls: 'center' }, h('div', { cls: 'small muted' }, 'Pagamenti ricorrenti del mese'), h('div', { cls: 'hero num' }, euro(m.total)),
      planMonth === cur && n > 0 && h('div', { cls: 'small muted' }, `Già pagati ${euro(m.paid)} · Da pagare ${euro(m.due)}`)),
    n ? h('details', { open: planOpen, ontoggle: (e) => { planOpen = e.target.open; } }, h('summary', {}, n === 1 ? 'Vedi il pagamento' : `Vedi i ${n} pagamenti`),
      m.items.map((i) => h('div', { cls: 'planrow' }, h('span', { cls: 'small muted num' }, L.formatDate(i.date).slice(0, 5)),
        h('span', { cls: 'name' }, `${byId(data.categories, i.categoryId).icon} ${i.note}`, i.paid && ' ', i.paid && h('span', { cls: 'small in num' }, '✓ pagato')), h('span', { cls: 'num' }, euro(i.cents)))))
      : h('div', { cls: 'small muted center' }, 'Nessun pagamento previsto.'));
}

function viewRecurring() {
  const all = [...data.recurring].sort((a, b) => (a.nextDate < b.nextDate ? -1 : a.nextDate > b.nextDate ? 1 : a.createdAt - b.createdAt));
  const row = (r) => h('button', { cls: 'row', onclick: () => openRecurring(r) }, h('span', { cls: 'ico' }, recIcon(r)),
    h('div', { cls: 'grow' }, h('div', {}, r.note),
      h('div', { cls: 'small muted' }, L.isFinished(r) ? `${r.total} rate su ${r.total}`
        : `${r.paused ? '' : `${L.formatDate(r.nextDate)} · `}${L.installmentLabel(r) || L.FREQUENCIES[r.freq].label}`)),
    h('span', { cls: `num ${r.type === 'entrata' ? 'in' : ''}` }, signed(r)));
  const finished = all.filter(L.isFinished), paused = all.filter((r) => r.paused && !L.isFinished(r));
  const debts = all.filter((r) => r.type === 'spesa' && L.remainingCents(r) > 0);
  return [
    h('div', { cls: 'bar' }, h('button', { onclick: () => { tab = 'altro'; render(); } }, '‹ Altro')),
    h('h1', {}, 'Ricorrenti'),
    data.recurring.some((r) => r.type === 'spesa') && planCard(),
    debts.length > 0 && h('div', { cls: 'card' }, h('div', { cls: 'top' }, h('span', {}, 'Rate ancora da pagare'),
      h('b', { cls: 'num' }, euro(debts.reduce((s, r) => s + L.remainingCents(r), 0))))),
    h('div', { cls: 'card list' }, all.filter(L.isActive).map(row),
      h('button', { cls: 'row link', onclick: () => openRecurring(null) }, h('span', { cls: 'ico' }, '+'), 'Aggiungi ricorrente')),
    h('p', { cls: 'small muted field' }, 'Affitto, stipendio, abbonamenti… Il giorno della scadenza li trovi nel Riepilogo, da confermare. La data indicata è quella della prossima scadenza.'),
    ...(paused.length ? [h('h2', {}, 'Sospesi'), h('div', { cls: 'card list' }, paused.map(row))] : []),
    ...(finished.length ? [h('h2', {}, 'Rate concluse'), h('div', { cls: 'card list' }, finished.map(row))] : []),
  ];
}

/* ---------- Piano mensile ---------- */

const planNow = () => data.meta.plan && L.planStatus(data.meta.plan, data.accounts, data.transactions, data.recurring, today());

/** Dopo una spesa libera dice subito quanto resta. */
function freeText(item) {
  const s = planNow();
  const fundId = data.meta.plan?.fundAccountId;
  if (fundId && [item.accountId, item.toAccountId].includes(fundId)) return `. Fondo: ${euro(L.accountBalances(data.accounts, data.transactions).get(fundId))}`;
  if (!s || item.type === 'trasferimento' || item.recurringId || !item.date.startsWith(s.month.ym)) return '';
  if (item.type === 'entrata') {
    if (item.categoryId === data.meta.plan.baseCategoryId) return s.ready ? `. Pronti per ${L.monthName(L.addMonths(s.month.ym, 1))}: ${euro(s.ready)}` : '';
    const one = L.planMonth(data.meta.plan, [item], [], s.month.ym, today());
    const free = one.extraFree + one.refunds;
    return [one.extraSaved && `. Al fondo il mese prossimo: ${euro(one.extraSaved)}`, free && `. Libero ${euro(free, { plus: true })}`].filter(Boolean).join('');
  }
  return s.month.left < 0 ? `. ⛔ Libero superato di ${euro(-s.month.left)}` : `. Liberi: ${euro(s.month.left)}`;
}

function openPlan() {
  const plan = data.meta.plan, cur = today().slice(0, 7), rule = plan ? L.ruleFor(plan, cur < plan.start ? plan.start : cur) : { base: 20000, save: 4000, cap: 6500 };
  const start = plan?.start || L.addMonths(cur, 1), waiting = cur < start;
  const money = (v) => h('input', { cls: 'input num', inputmode: 'decimal', autocomplete: 'off', placeholder: '0,00', value: v ? L.centsToInput(v) : '' });
  const base = money(rule.base), save = money(rule.save), cap = money(rule.cap);
  const incomes = sortedCategories().filter((c) => c.kind === 'entrata' && (!c.archived || c.id === plan?.baseCategoryId));
  let baseCategoryId = plan?.baseCategoryId || incomes[0].id;
  const field = (label, input) => h('label', { cls: 'field' }, h('span', {}, label), input);
  const places = sortedAccounts().filter((a) => !a.archived || a.id === plan?.fundAccountId);
  let fundAccountId = plan?.fundAccountId || places.find((a) => /revolut/i.test(a.name))?.id || 'new';
  sheet('Il tuo piano', null, (error) => [
    h('div', { cls: 'scroll' },
      field('Entrata fissa del mese', base),
      select('Categoria con cui la registri', incomes.map((c) => [c.id, `${c.icon} ${c.name}`]), baseCategoryId, (v) => { baseCategoryId = v; }),
      field('Da risparmiare ogni mese', save), field('Tetto per abbonamenti e rate', cap),
      select('Dove tieni il fondo', [...places.map((a) => [a.id, `${accIcon(a)} ${a.name}`]), ...(places.some((a) => /revolut/i.test(a.name)) ? [] : [['new', '➕ Nuovo conto “Revolut”']])], fundAccountId, (v) => { fundAccountId = v; }),
      h('p', { cls: 'small muted field' }, waiting ? `Il piano parte il 1 ${L.monthLabel(start).toLowerCase()}. L’entrata fissa che arriva in un mese vale per quello dopo.` : 'Le modifiche valgono da questo mese in poi.')),
    error, h('button', { cls: 'btn main' }, 'Salva'),
  ], async () => {
    const read = (i) => (i.value.trim() === '' ? 0 : L.parseEuro(i.value) ?? -1);
    const r = { base: read(base), save: read(save), cap: read(cap) };
    if ([r.base, r.save, r.cap].some((v) => v < 0)) return 'Importo non valido. Esempio: 200';
    if (!r.base) return 'Inserisci la tua entrata fissa.';
    if (r.save > r.base) return 'Il risparmio non può superare l’entrata fissa.';
    if (fundAccountId !== 'new' && places.filter((a) => a.id !== fundAccountId).length === 0) return 'Il fondo deve stare su un conto diverso da quello di tutti i giorni.';
    const acc = fundAccountId === 'new' && { id: crypto.randomUUID(), createdAt: now(), archived: false, name: 'Revolut', type: 'prepagata', initialCents: 0 };
    await commit({ put: acc ? { accounts: [acc] } : {}, meta: { plan: { ...L.setRule(plan || { start, rules: [] }, waiting ? start : cur, r), baseCategoryId, fundAccountId: acc ? acc.id : fundAccountId } } });
    toast('Piano salvato');
    return null;
  });
}

/** Il fondo e la ricarica del mese. */
function fundCard(s, acc) {
  const why = [`${euro(s.month.save)} di risparmio`];
  const also = (c, plus, minus) => { if (c) why.push(c > 0 ? `+ ${euro(c)} ${plus}` : `− ${euro(-c)} ${minus}`); };
  also(s.carried, 'avanzati dal Libero', 'di sforo'); also(s.extra, 'dagli extra', ''); also(s.other, 'di mesi precedenti', 'già spostati o da recuperare');
  also(-s.month.moved, 'ripresi dal fondo', 'già spostati');
  const late = data.recurring.some((r) => r.type === 'spesa' && L.isActive(r) && r.nextDate < `${s.month.ym}-01`);
  return h('div', { cls: 'card' }, h('div', { cls: 'top' }, h('span', {}, '✈️ Il tuo fondo'), h('b', { cls: `num big ${s.fund < 0 ? 'bad' : ''}` }, euro(s.fund))),
    h('div', { cls: 'small muted' }, `Su ${acc.name}`, s.month.fundSpent > 0 && ` · usati ${euro(s.month.fundSpent)} questo mese`),
    s.toMove > 0 ? h('div', { cls: 'move' }, h('div', { cls: 'top' }, h('b', {}, `Da spostare su ${acc.name}`), h('b', { cls: 'num' }, euro(s.toMove))),
      why.length > 1 && h('div', { cls: 'small muted' }, why.join(' ')),
      s.awaited > 0 && h('div', { cls: 'small' }, `⏳ Aspetta che arrivino i ${euro(s.awaited)} di ${L.monthName(s.month.ym)}.`),
      late && h('div', { cls: 'small' }, '⏳ Prima conferma nel Riepilogo i pagamenti del mese scorso.'),
      h('button', { cls: 'btn main wide', onclick: () => guard(() => moveToFund(s.toMove, acc)) }, 'Fatto, li ho spostati'))
      : h('div', { cls: 'move small' }, s.toMove < 0 ? `Questo mese non spostare nulla: ${euro(-s.toMove)} si recuperano il mese prossimo.` : '✅ Ricarica del mese fatta.'));
}
let moving = false;
/** Registra come trasferimento la ricarica che hai già fatto nell'app della carta. */
async function moveToFund(cents, acc) {
  if (moving) return; // doppio tocco
  moving = true;
  try {
    const others = sortedAccounts().filter((a) => !a.archived && a.id !== acc.id), plan = data.meta.plan;
    // Si parte dal conto su cui è arrivata l'ultima entrata fissa
    const last = data.transactions.filter((t) => t.type === 'entrata' && t.categoryId === plan.baseCategoryId).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    const from = byId(others, last?.accountId) || byId(others, data.meta.lastAccountId) || others[0];
    if (!from) return;
    const item = { id: crypto.randomUUID(), type: 'trasferimento', amountCents: cents, date: today(), accountId: from.id, toAccountId: acc.id, categoryId: null, note: 'Ricarica del fondo', createdAt: now(), updatedAt: now() };
    await commit({ put: { transactions: [item] } });
    toast(`${euro(cents)} da ${from.name} a ${acc.name}`, 'Annulla', () => commit({ del: { transactions: [item.id] } }));
  } finally { moving = false; }
}
function viewBudget() {
  const plan = data.meta.plan, cur = today().slice(0, 7);
  if (!plan) {
    return [h('h1', {}, 'Budget'), h('div', { cls: 'card' }, h('b', {}, 'Prima il risparmio'),
      h('p', { cls: 'field' }, 'Ogni mese metti da parte una cifra, copri abbonamenti e rate, e il resto è libero.'),
      h('button', { cls: 'btn main wide', onclick: openPlan }, 'Crea il tuo piano'))];
  }
  const part = (icon, name, cents, note) => h('div', { cls: 'catrow' }, h('div', { cls: 'top' }, h('span', {}, `${icon} ${name}`), h('b', { cls: 'num' }, euro(cents))),
    h('div', { cls: 'small muted' }, note));
  const coming = (from) => [0, 1, 2].map((n) => L.planMonth(plan, [], data.recurring, L.addMonths(from, n), today()))
    .map((x) => part('🗓️', L.monthName(x.ym), x.free, `Con ${euro(x.commitments)} di impegni${x.commitments > x.cap ? ' ⚠️' : ''}`));
  const edit = h('button', { cls: 'btn wide', onclick: openPlan }, 'Modifica il piano');
  const fundAcc = byId(data.accounts, plan.fundAccountId);
  const choose = !fundAcc && h('div', { cls: 'card notice' }, h('b', {}, '✈️ Dove tieni il fondo?'),
    h('p', { cls: 'field' }, 'Mettilo su un conto a parte, come la Revolut: il fondo sarà il suo saldo.'), h('button', { cls: 'btn main wide', onclick: openPlan }, 'Scegli il conto'));
  if (cur < plan.start) {
    const f = L.planMonth(plan, [], data.recurring, plan.start, today()), name = L.monthName(plan.start), before = L.addMonths(plan.start, -1);
    const got = L.planMonth(plan, data.transactions, [], before, today()).baseReceived;
    return [h('h1', {}, 'Budget'),
      h('div', { cls: 'card herocard' }, h('span', { cls: 'small muted' }, 'Il piano parte il'), h('div', { cls: 'hero' }, `1 ${name}`),
        h('div', { cls: 'small muted' }, 'Fino ad allora registra tutto come sempre.')), choose,
      h('h2', {}, `Come si dividerà ${name}`),
      h('div', { cls: 'card' }, part('🌱', 'Risparmio', f.save, fundAcc ? `Da spostare su ${fundAcc.name} il 1 ${name}` : 'I primi soldi del tuo fondo'),
        part('🔁', 'Impegni', f.commitments, `${f.commitments > f.cap ? '⚠️ Oltre il tetto di ' : 'Tetto '}${euro(f.cap)}`), part('🎈', 'Libero', f.free, 'Quello che resta')),
      h('div', { cls: 'card small' }, got >= f.base ? `✅ L’entrata fissa per ${name} è arrivata: ${euro(got)}.` : `📥 I ${euro(f.base)} che arrivano a ${L.monthName(before)} valgono per ${name}.`),
      h('h2', {}, 'Libero nei mesi dopo'), h('div', { cls: 'card' }, coming(L.addMonths(plan.start, 1))), edit];
  }
  const s = planNow(), isNow = month >= cur, started = month >= plan.start;
  const m = isNow ? s.month : started && L.planMonth(plan, data.transactions, data.recurring, month, today());
  if (!m) return [monthNav(), h('div', { cls: 'empty' }, `Il piano parte da ${L.monthLabel(plan.start)}.`)];
  const bar = h('progress', { max: 100, cls: 'gold', 'aria-label': 'Libero già speso' });
  bar.value = m.free > 0 ? Math.min(100, Math.floor((m.spent * 100) / m.free)) : 100;
  const over = m.commitments > m.cap;
  return [
    monthNav(),
    h('div', { cls: 'card herocard' }, h('span', { cls: 'small muted' }, isNow ? 'Puoi ancora spendere' : m.left < 0 ? 'Hai superato il Libero di' : 'Avanzati, da mettere nel fondo'),
      h('div', { cls: 'hero num' }, euro(isNow ? m.left : Math.abs(m.left))), bar,
      h('div', { cls: 'small muted' }, `Spesi ${euro(m.spent)} di ${euro(m.free)}`, isNow && m.left > 0 && ` · circa ${euro(Math.floor(m.left / s.daysLeft))} al giorno`)),
    isNow && m.left < 0 && h('div', { cls: 'card notice' }, `⛔ Hai superato il Libero: ${euro(-m.left)} il mese prossimo ne sposterai di meno nel fondo.`),
    isNow && s.awaited > 0 && h('div', { cls: 'card notice small' }, `Devono ancora arrivare ${euro(s.awaited)} per ${L.monthName(cur)}. Nel frattempo usi i soldi che hai già.`),
    h('h2', {}, 'Come si divide il mese'),
    h('div', { cls: 'card' },
      part('🌱', 'Risparmio', m.save, m.extraSaved ? `Più ${euro(m.extraSaved)} dagli extra, il mese prossimo` : 'Messi da parte per primi'),
      part('🔁', 'Impegni', m.commitments, `${over ? '⚠️ Oltre il tetto di ' : 'Tetto '}${euro(m.cap)} · ${m.due ? `da pagare ${euro(m.due)}` : 'tutto pagato'}`),
      part('🎈', 'Libero', m.free, [m.extraFree && `${euro(m.extraFree)} dagli extra`, m.refunds && `${euro(m.refunds)} di rimborsi`].filter(Boolean).join(' + ') || 'Quello che resta')),
    isNow && (choose || fundCard(s, fundAcc)),
    isNow && h('h2', {}, 'Libero nei prossimi mesi'),
    isNow && h('div', { cls: 'card' }, coming(L.addMonths(cur, 1))),
    isNow && edit,
  ];
}

/* ---------- Categorie ---------- */

const ICONS = [...'🛒🍕☕🍺🏠💡💧🔥📱💻📺🚌🚗⛽🚲🚆🛵💊🦷🏥💇🧘⚽🎬🎮🎵📚🎓👶🐶🐱👕👟💄🎁🎉🌴🧳🔧🪴🔁🧾🏦📦💼💰📈🎨'];
let categoryKind = 'spesa';

function openCategory(old) {
  const c = old ? { ...old } : { id: crypto.randomUUID(), name: '', icon: '🏷️', kind: categoryKind, archived: false,
    order: Math.max(-1, ...data.categories.map((x) => x.order)) + 1 };
  const name = h('input', { cls: 'input', maxlength: 24, autocomplete: 'off', value: c.name });
  const own = h('input', { cls: 'input', autocomplete: 'off', placeholder: 'Oppure scrivi un’emoji', 'aria-label': 'Altra emoji',
    oninput: () => { const s = L.firstSymbol(own.value); if (s) { c.icon = s; draw(); } } });
  const preview = h('div', { cls: 'preview', 'aria-hidden': 'true' });
  const grid = h('div', { cls: 'icons', role: 'group', 'aria-label': 'Icona' });
  const draw = () => {
    preview.textContent = c.icon;
    grid.replaceChildren(...ICONS.map((i) => h('button', { type: 'button', 'aria-pressed': String(i === c.icon),
      onclick: () => { c.icon = i; own.value = ''; draw(); } }, i)));
  };
  draw();
  const uses = data.transactions.filter((t) => t.categoryId === c.id).length;
  const planned = data.recurring.some((r) => r.categoryId === c.id) || data.meta.plan?.baseCategoryId === c.id;
  const others = data.categories.some((x) => x.kind === c.kind && !x.archived && x.id !== c.id);
  const secondary = (text, fn) => h('button', { type: 'button', cls: 'btn', onclick: () => guard(async () => { if (await fn() !== false) d.close(); }) }, text);
  const d = sheet(old ? 'Modifica categoria' : `Nuova categoria di ${c.kind}`, null, (error) => [
    h('div', { cls: 'scroll' }, preview,
      h('label', { cls: 'field' }, h('span', {}, 'Nome'), name),
      h('div', { cls: 'field' }, h('span', {}, 'Icona'), grid), h('div', { cls: 'field' }, own),
      old && h('p', { cls: 'small muted field' }, uses === 0 ? 'Mai usata.'
        : `Usata in ${uses} ${uses === 1 ? 'movimento' : 'movimenti'}. Se cambi nome o icona, cambiano anche lì. Se la archivi, lo storico resta.`, planned && ' La usa anche un ricorrente o il piano mensile.'),
      old && (old.archived || others) && secondary(old.archived ? 'Riattiva' : 'Archivia', async () => {
        await commit({ put: { categories: [{ ...old, archived: !old.archived }] } });
        toast(old.archived ? 'Categoria riattivata' : 'Categoria archiviata');
      }),
      old && uses === 0 && !planned && (old.archived || others) && secondary('Elimina', async () => {
        if (!await ask('Eliminare la categoria?', `“${old.name}” non è usata in nessun movimento.`, 'Elimina')) return false;
        return commit({ del: { categories: [old.id] } });
      })),
    error, h('button', { cls: 'btn main' }, 'Salva'),
  ], async () => {
    c.name = name.value.trim().replace(/\s+/g, ' ');
    const err = L.validateCategory(c, data.categories);
    if (err) return err;
    await commit({ put: { categories: [c] } });
    toast('Categoria salvata');
    return null;
  });
}

function viewCategories() {
  const all = sortedCategories().filter((c) => c.kind === categoryKind);
  const active = all.filter((c) => !c.archived), archived = all.filter((c) => c.archived);
  const row = (c, i) => h('div', { cls: 'row split' },
    h('button', { cls: 'row', onclick: () => openCategory(c) }, h('span', { cls: 'ico' }, c.icon), h('div', { cls: 'grow' }, h('div', {}, c.name))),
    i > 0 && h('button', { cls: 'up', 'aria-label': `Sposta su ${c.name}`,
      onclick: () => guard(() => commit({ put: { categories: L.moveCategoryUp(data.categories, c.id) } })) }, '↑'));
  return [
    h('div', { cls: 'bar' }, h('button', { onclick: () => { tab = 'altro'; render(); } }, '‹ Altro')),
    h('h1', {}, 'Categorie'),
    h('div', { cls: 'field' }, segmented([['spesa', 'Spese'], ['entrata', 'Entrate']], categoryKind, (v) => { categoryKind = v; render(); }, 'Tipo di categoria')),
    h('div', { cls: 'card list' }, active.map(row),
      h('button', { cls: 'row link', onclick: () => openCategory(null) }, h('span', { cls: 'ico' }, '+'), 'Aggiungi categoria')),
    h('p', { cls: 'small muted field' }, 'Tocca una categoria per modificarla. Con ↑ la sposti più in alto anche in “Nuovo movimento”.'),
    ...(archived.length ? [h('h2', {}, 'Archiviate'), h('div', { cls: 'card list' }, archived.map((c) => row(c, 0)))] : []),
  ];
}

/* ---------- Backup ---------- */

function exportBackup() {
  return guard(async () => {
    const at = now();
    const { accounts, categories, transactions, recurring, meta } = data;
    const text = await L.createBackup({ accounts, categories, transactions, recurring,
      settings: { theme: meta.theme || 'auto', reminderDays: meta.reminderDays || 14, plan: meta.plan || null } }, at);
    const stamp = `${today()}-${new Date(at).toTimeString().slice(0, 5).replace(':', '')}`;
    const file = new File([text], `finanze-backup-${stamp}.json`, { type: 'application/json' });
    let done = false;
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); done = true; } catch (e) { if (e.name === 'AbortError') return; }
    }
    if (!done) {
      const url = URL.createObjectURL(file);
      const a = h('a', { href: url, download: file.name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (!await ask('Hai salvato il file?', `Controlla di avere “${file.name}” prima di confermare.`, 'Sì, salvato', 'No')) return;
    }
    await setMeta({ lastBackupAt: at, snoozedUntil: 0 });
    toast('Backup registrato');
  });
}

function importBackup() {
  const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => guard(async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    let b;
    try { b = await L.readBackup(await file.text()); } catch (e) {
      await ask('Backup non utilizzabile', `${e.message}\n\nI tuoi dati attuali non sono stati toccati.`, 'Ho capito', null);
      return;
    }
    const when = new Date(b.exportedAt);
    const count = (d) => `${d.transactions.length} movimenti, ${d.recurring.length} ricorrenti, ${d.accounts.length} conti`;
    const ok = await ask('Ripristinare questo backup?',
      `Backup del ${L.formatDate(L.toISODate(when))}, ore ${when.toTimeString().slice(0, 5)}\n${count(b.data)}` +
      (data.accounts.length ? `\n\nSostituirà tutti i dati attuali (${count(data)}). Non si può annullare.` : ''), 'Ripristina');
    if (!ok) return;
    const s = b.data.settings;
    await DB.replaceAll(b.data, {
      theme: ['auto', 'chiaro', 'scuro'].includes(s.theme) ? s.theme : 'auto',
      reminderDays: [7, 14, 30].includes(s.reminderDays) ? s.reminderDays : 14,
      lastBackupAt: b.exportedAt, lastChangeAt: b.exportedAt, firstUseAt: data.meta.firstUseAt || now(), snoozedUntil: 0, lastAccountId: null, plan: s.plan || null,
    });
    navigator.storage?.persist?.();
    await reload();
    tab = 'riepilogo';
    render();
    toast('Backup ripristinato');
  }) });
  document.body.append(input);
  input.click();
}

/* ---------- Schermate ---------- */

function monthNav() {
  const go = (n) => () => { month = L.addMonths(month, n); render(); };
  return h('div', { cls: 'month' },
    h('button', { 'aria-label': 'Mese precedente', onclick: go(-1) }, '‹'),
    h('h1', {}, L.monthLabel(month)),
    h('button', { 'aria-label': 'Mese successivo', disabled: month >= today().slice(0, 7), onclick: go(1) }, '›'));
}

function notices() {
  const list = [];
  if (waitingWorker) list.push(h('div', { cls: 'card notice' }, h('b', {}, 'È pronta una nuova versione'),
    h('div', { cls: 'actions' }, h('button', { cls: 'btn main', onclick: () => waitingWorker.postMessage('aggiorna') }, 'Aggiorna ora'))));
  if (L.needsBackup({ ...data.meta, days: data.meta.reminderDays }, now())) {
    const last = data.meta.lastBackupAt;
    list.push(h('div', { cls: 'card notice' }, h('b', {}, '⚠️ È ora di fare un backup'),
      h('p', { cls: 'small' }, last ? `L’ultimo è del ${L.formatDate(L.toISODate(new Date(last)))}.` : 'Non ne hai ancora fatto uno: i dati esistono solo su questo telefono.'),
      h('div', { cls: 'actions' },
        h('button', { cls: 'btn', onclick: () => guard(() => setMeta({ snoozedUntil: now() + L.DAY })) }, 'Domani'),
        h('button', { cls: 'btn main', onclick: exportBackup }, 'Fai backup'))));
  }
  return list;
}

function viewSummary() {
  const isNow = month === today().slice(0, 7);
  const end = `${month}-${L.daysInMonth(month)}`;
  const balances = L.accountBalances(data.accounts, data.transactions, isNow ? null : end);
  const c = L.compareMonths(data.transactions, month, today());
  const total = L.totalBalance(balances), fundAcc = byId(data.accounts, data.meta.plan?.fundAccountId), fund = fundAcc ? balances.get(fundAcc.id) : 0;
  const half = (label, cents) => h('div', { cls: 'card herocard' }, h('span', { cls: 'small muted' }, label), h('b', { cls: 'num' }, euro(cents)));
  const delta = (v) => (v === 0 ? 'come' : `${euro(v, { plus: true })} su`) + ` ${c.label}`;
  const tile = (label, v, prev, cls) => h('div', { cls: 'card' }, h('span', { cls: 'small muted' }, label),
    h('b', { cls: `num ${cls}` }, euro(v)), h('span', { cls: 'small muted' }, delta(v - prev)));
  return [
    monthNav(), ...notices(), dueCard(), tomorrowCard(),
    h('div', { cls: 'card herocard' },
      h('span', { cls: 'small muted' }, isNow ? 'Saldo totale' : `Saldo al ${L.formatDate(end)}`),
      h('div', { cls: 'hero num' }, euro(total))),
    fundAcc && h('div', { cls: 'tiles halves' }, half('💳 Fuori dal fondo', total - fund), half('✈️ Fondo', fund)),
    h('div', { cls: 'card list' }, sortedAccounts().filter((a) => a !== fundAcc && (!a.archived || balances.get(a.id) !== 0)).map((a) =>
      h('div', { cls: 'row' }, h('span', { cls: 'ico' }, accIcon(a)), h('div', { cls: 'grow' }, h('div', {}, a.name)),
        h('span', { cls: `num ${balances.get(a.id) < 0 ? 'bad' : ''}` }, euro(balances.get(a.id)))))),
    h('div', { cls: 'tiles' },
      tile('Entrate', c.current.income, c.previous.income, 'in'), tile('Spese', c.current.expense, c.previous.expense, '')),
    h('div', { cls: 'card bar' }, h('span', {}, 'Entrate meno spese'), h('b', { cls: 'num' }, euro(c.current.net, { plus: true }))),
    h('h2', {}, 'Spese per categoria'),
    h('div', { cls: 'card' }, c.categories.length ? c.categories.map((x) => {
      const k = byId(data.categories, x.id);
      const share = c.current.expense ? Math.round((x.cents * 100) / c.current.expense) : 0;
      const bar = h('progress', { max: c.categories[0].cents || 1, 'aria-label': `${k.name}: ${share}% delle spese` });
      bar.value = x.cents;
      return h('button', { cls: 'catrow', onclick: () => {
        filter = { ...L.NO_FILTER, categoryId: x.id, period: 'meseScelto', from: `${month}-01`, to: end };
        openSearch('riepilogo');
      } },
        h('div', { cls: 'top' }, h('span', {}, `${k.icon} ${k.name}`), h('b', { cls: 'num' }, euro(x.cents))), bar,
        h('div', { cls: 'sub small muted' }, h('span', {}, `${share}%`), h('span', {}, delta(x.cents - x.prevCents))));
    }) : h('div', { cls: 'empty' }, 'Nessuna spesa in questo mese.')),
  ];
}

/** Elenco di movimenti raggruppati per giorno. */
function dayList(list) {
  const out = [];
  let day = null, box = null;
  for (const t of list) {
    if (t.date !== day) {
      day = t.date;
      box = h('div', { cls: 'card list' });
      out.push(h('h2', {}, L.formatDate(day) + (day === today() ? ' · oggi' : '')), box);
    }
    const acc = byId(data.accounts, t.accountId).name;
    const c = byId(data.categories, t.categoryId);
    const transfer = t.type === 'trasferimento';
    const place = transfer ? `${acc} → ${byId(data.accounts, t.toAccountId).name}` : acc;
    box.append(h('button', { cls: 'row', onclick: () => openTransaction(t) },
      h('span', { cls: 'ico' }, transfer ? '🔄' : c.icon),
      h('div', { cls: 'grow' }, h('div', {}, transfer ? 'Trasferimento' : c.name),
        h('div', { cls: 'small muted' }, [place, t.note].filter(Boolean).join(' · '))),
      h('span', { cls: `num ${t.type === 'entrata' ? 'in' : transfer ? 'muted' : ''}` },
        transfer ? euro(t.amountCents) : euro(t.type === 'spesa' ? -t.amountCents : t.amountCents, { plus: true }))));
  }
  return out;
}

function viewTransactions() {
  const list = L.sortTransactions(data.transactions.filter((t) => t.date.startsWith(month)));
  return [monthNav(),
    h('button', { cls: 'input searchbtn', onclick: () => { filter = { ...L.NO_FILTER }; openSearch('movimenti'); $('#q').focus(); } }, '🔍 Cerca in tutti i movimenti'),
    ...(list.length ? dayList(list) : [h('div', { cls: 'empty' }, 'Nessun movimento in questo mese. Tocca + per aggiungerne uno.')])];
}

/* ---------- Ricerca e filtri ---------- */

const PAGE = 200;
const TYPES = [['', 'Tutti'], ['spesa', 'Spese'], ['entrata', 'Entrate'], ['trasferimento', 'Trasferim.']];
let filter = { ...L.NO_FILTER };
let searchFrom = 'movimenti';
let limit = PAGE;

function openSearch(from) { searchFrom = from; limit = PAGE; tab = 'cerca'; shown = null; render(); }

/** I filtri attivi, ognuno con il modo per toglierlo. */
function activeFilters() {
  const f = filter, out = [];
  const add = (text, off) => out.push([text, off]);
  if (f.type) add(TYPES.find(([v]) => v === f.type)[1], { type: '' });
  if (f.period === 'date') add(`${L.formatDate(f.from)} – ${L.formatDate(f.to)}`, { period: 'tutto' });
  else if (f.period === 'meseScelto') add(L.monthLabel(f.from.slice(0, 7)), { period: 'tutto' });
  else if (f.period !== 'tutto') add(L.PERIODS[f.period], { period: 'tutto' });
  if (f.accountId) add(byId(data.accounts, f.accountId).name, { accountId: '' });
  if (f.categoryId) { const c = byId(data.categories, f.categoryId); add(`${c.icon} ${c.name}`, { categoryId: '' }); }
  if (f.min !== null) add(`da ${euro(f.min)}`, { min: null });
  if (f.max !== null) add(`fino a ${euro(f.max)}`, { max: null });
  return out;
}

function viewSearch() {
  // Conto o categoria potrebbero essere stati eliminati nel frattempo
  if (!byId(data.accounts, filter.accountId)) filter.accountId = '';
  if (!byId(data.categories, filter.categoryId)) filter.categoryId = '';
  const results = h('div');
  const draw = () => {
    const found = L.sortTransactions(L.filterTransactions(data.transactions, filter, data.accounts, data.categories, today()));
    const sum = L.totals(found);
    results.replaceChildren(
      h('div', { cls: 'card', role: 'status' },
        h('b', {}, found.length === 1 ? '1 movimento' : `${found.length} movimenti`),
        h('div', { cls: 'bar small muted' }, h('span', { cls: 'num' }, `Entrate ${euro(sum.income)}`), h('span', { cls: 'num' }, `Spese ${euro(sum.expense)}`))),
      ...(found.length ? dayList(found.slice(0, limit)) : [h('div', { cls: 'empty' }, 'Nessun movimento trovato. Prova a togliere un filtro.')]),
      found.length > limit ? h('button', { cls: 'btn wide', onclick: () => { limit += PAGE; draw(); } }, 'Mostra altri') : '');
  };
  draw();
  const q = h('input', { id: 'q', cls: 'input', type: 'search', placeholder: 'Testo o importo', 'aria-label': 'Cerca',
    autocomplete: 'off', enterkeyhint: 'search', value: filter.text,
    oninput: () => { filter.text = q.value; limit = PAGE; draw(); }, onkeydown: (e) => { if (e.key === 'Enter') q.blur(); } });
  const active = activeFilters();
  return [
    h('div', { cls: 'bar' }, h('button', { onclick: () => { tab = searchFrom; render(); } }, searchFrom === 'riepilogo' ? '‹ Riepilogo' : '‹ Movimenti')),
    h('h1', {}, 'Cerca'),
    h('div', { cls: 'actions' }, q, h('button', { cls: 'btn filterbtn', onclick: openFilters }, active.length ? `Filtri (${active.length})` : 'Filtri')),
    active.length > 0 && h('div', { cls: 'chips' }, active.map(([text, off]) =>
      h('button', { 'aria-label': `Togli filtro ${text}`, onclick: () => { filter = { ...filter, ...off }; limit = PAGE; render(); } }, `${text} ✕`))),
    results,
  ].filter(Boolean);
}

function openFilters() {
  const f = { ...filter };
  const box = h('div', { cls: 'scroll' });
  const money = (label, v) => h('input', { cls: 'input num', inputmode: 'decimal', placeholder: label, 'aria-label': `Importo ${label.toLowerCase()}`, autocomplete: 'off', value: v === null ? '' : L.centsToInput(v) });
  const min = money('Minimo', f.min), max = money('Massimo', f.max);
  const draw = () => {
    const custom = f.period === 'date';
    if (custom) { f.from ||= `${today().slice(0, 7)}-01`; f.to ||= today(); }
    const cats = sortedCategories().filter((c) => !f.type || c.kind === f.type);
    if (!cats.some((c) => c.id === f.categoryId)) f.categoryId = '';
    const periods = Object.entries(L.PERIODS);
    if (f.period === 'meseScelto') periods.splice(1, 0, ['meseScelto', L.monthLabel(f.from.slice(0, 7))]);
    const both = (c) => (f.type ? '' : c.kind === 'spesa' ? ' (spesa)' : ' (entrata)');
    box.replaceChildren(
      h('div', { cls: 'field' }, segmented(TYPES, f.type, (v) => { f.type = v; draw(); }, 'Tipo di movimento')),
      select('Periodo', periods, f.period, (v) => { if (f.period === 'meseScelto') f.from = f.to = ''; f.period = v; draw(); }),
      custom ? h('div', { cls: 'two' }, dateField(f.from, (v) => { f.from = v; }, 'Dal'), dateField(f.to, (v) => { f.to = v; }, 'Al')) : '',
      select('Conto', [['', 'Tutti i conti'], ...sortedAccounts().map((a) => [a.id, `${accIcon(a)} ${a.name}`])], f.accountId, (v) => { f.accountId = v; }),
      f.type === 'trasferimento' ? '' : select('Categoria', [['', 'Tutte le categorie'], ...cats.map((c) => [c.id, `${c.icon} ${c.name}${both(c)}`])], f.categoryId, (v) => { f.categoryId = v; }),
      h('div', { cls: 'field' }, h('span', {}, 'Importo'), h('div', { cls: 'two' }, min, max)));
    if (f.type === 'trasferimento') f.categoryId = '';
  };
  draw();
  sheet('Filtri', (close) => h('button', { type: 'button', onclick: () => { filter = { ...L.NO_FILTER, text: filter.text }; close(); limit = PAGE; render(); } }, 'Azzera'),
    (error) => [box, error, h('button', { cls: 'btn main' }, 'Mostra risultati')],
    () => {
      const read = (i) => (i.value.trim() === '' ? null : L.parseEuro(i.value) ?? NaN);
      f.min = read(min); f.max = read(max);
      if ([f.min, f.max].some((v) => Number.isNaN(v) || v < 0)) return 'Importo non valido. Esempio: 12,50';
      if (f.min !== null && f.max !== null && f.min > f.max) return 'Il minimo è più alto del massimo.';
      if (f.period === 'date' && f.from > f.to) return 'La prima data viene dopo la seconda.';
      filter = f; limit = PAGE;
      render();
      return null;
    });
}

function viewOther() {
  const m = data.meta;
  const balances = L.accountBalances(data.accounts, data.transactions);
  return [
    h('h1', {}, 'Altro'),
    h('h2', {}, 'Conti'),
    h('div', { cls: 'card list' },
      sortedAccounts().map((a) => h('button', { cls: 'row', onclick: () => openAccount(a) }, h('span', { cls: 'ico' }, accIcon(a)),
        h('div', { cls: 'grow' }, h('div', {}, a.name), a.archived && h('div', { cls: 'small muted' }, 'Archiviato')),
        h('span', { cls: 'num' }, euro(balances.get(a.id))), h('span', { cls: 'muted' }, '›'))),
      h('button', { cls: 'row link', onclick: () => openAccount(null) }, h('span', { cls: 'ico' }, '+'), 'Aggiungi conto')),
    h('h2', {}, 'Organizza'),
    h('div', { cls: 'card list' }, h('button', { cls: 'row', onclick: () => { tab = 'ricorrenti'; render(); } }, h('span', { cls: 'ico' }, '🗓️'),
      h('div', { cls: 'grow' }, 'Movimenti ricorrenti'), h('span', { cls: 'muted' }, '›')), h('button', { cls: 'row', onclick: () => { tab = 'categorie'; render(); } }, h('span', { cls: 'ico' }, '🏷️'),
      h('div', { cls: 'grow' }, 'Gestisci categorie'), h('span', { cls: 'muted' }, '›'))),
    h('h2', {}, 'Backup'),
    h('div', { cls: 'card' },
      h('p', {}, m.lastBackupAt ? `Ultimo backup: ${L.formatDate(L.toISODate(new Date(m.lastBackupAt)))}` : 'Nessun backup ancora.'),
      h('p', { cls: 'small muted' }, 'Il file contiene tutti i tuoi dati e non ha password: conservalo in un posto sicuro.'),
      h('div', { cls: 'actions' }, h('button', { cls: 'btn', onclick: importBackup }, 'Ripristina'),
        h('button', { cls: 'btn main', onclick: exportBackup }, 'Fai backup')),
      h('div', { cls: 'field' }, h('span', {}, 'Promemoria ogni'),
        segmented([[7, '7 giorni'], [14, '14 giorni'], [30, '30 giorni']], m.reminderDays || 14, (v) => guard(() => setMeta({ reminderDays: v })), 'Promemoria backup'))),
    h('h2', {}, 'Aspetto'),
    segmented([['auto', 'Automatico'], ['chiaro', 'Chiaro'], ['scuro', 'Scuro']], m.theme || 'auto', (v) => guard(() => setMeta({ theme: v })), 'Tema'),
    h('p', { cls: 'small muted empty' }, `Finanze ${L.APP_VERSION} · I dati restano su questo telefono.`),
  ];
}

/** Aperta in Safari su iPhone: i dati inseriti qui NON passerebbero nell'app installata. */
const inSafariTab = () => 'standalone' in navigator && !navigator.standalone && navigator.maxTouchPoints > 1;
let justTrying = false;

function viewInstall() {
  return [
    h('h1', {}, 'Prima installa l’app'),
    h('div', { cls: 'card' },
      h('p', {}, '1. Tocca il pulsante Condividi di Safari (il quadrato con la freccia; se non lo vedi, tocca prima •••).'),
      h('p', { cls: 'field' }, '2. Scegli “Aggiungi alla schermata Home”. Se compare “Apri come app web”, lascialo attivo.'),
      h('p', { cls: 'field' }, '3. Chiudi Safari e apri Finanze dalla nuova icona.')),
    h('p', { cls: 'small muted card' }, 'Safari e l’app installata hanno archivi separati: quello che inserisci qui non comparirebbe nell’app.'),
    h('button', { cls: 'btn wide', onclick: () => { justTrying = true; render(); } }, 'Continua qui solo per provare'),
  ];
}

function viewWelcome() {
  const error = h('div', { cls: 'error', role: 'alert' });
  const rows = Object.entries(L.ACCOUNT_TYPES).map(([type, { label, icon }]) => ({ type, label, icon, bal: balanceInput(0) }));
  let busy = false;
  return [
    h('h1', {}, 'Benvenuto in Finanze'),
    h('p', { cls: 'muted' }, 'Quanto c’è adesso in ogni conto? Potrai correggere più avanti.'),
    h('form', { novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      if (busy) return;
      const at = now();
      const accounts = rows.map((r, i) => ({ id: crypto.randomUUID(), name: r.label, type: r.type, initialCents: r.bal.read(), archived: false, createdAt: at + i }));
      if (accounts.some((a) => a.initialCents === null)) { error.textContent = 'Un importo non è valido. Esempio: 1.234,56'; return; }
      busy = true;
      guard(async () => {
        navigator.storage?.persist?.(); // chiede al telefono di non eliminare i dati per fare spazio
        await commit({ put: { accounts, categories: L.DEFAULT_CATEGORIES.map((c, order) => ({ ...c, order })) }, meta: { firstUseAt: at } });
      }).finally(() => { busy = false; });
    } },
    rows.map((r) => h('div', { cls: 'card' }, h('label', {}, h('b', {}, `${r.icon} ${r.label}`), h('div', { cls: 'field' }, r.bal.input)), r.type === 'corrente' && r.bal.check)),
    error, h('button', { cls: 'btn main wide' }, 'Inizia')),
    h('button', { cls: 'btn wide', onclick: importBackup }, 'Ho già un backup da ripristinare'),
  ];
}

const VIEWS = { riepilogo: viewSummary, movimenti: viewTransactions, altro: viewOther, categorie: viewCategories, cerca: viewSearch, ricorrenti: viewRecurring, budget: viewBudget };

const systemDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = data.meta.theme || 'auto';
  const dark = t === 'scuro' || (t === 'auto' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'scuro' : 'chiaro';
  $('meta[name=theme-color]').content = dark ? '#160e0f' : '#faf6f0';
}

let shown = null;
function render() {
  applyTheme();
  const ready = data.accounts.length > 0;
  const gate = inSafariTab() && !justTrying && !ready;
  const key = gate ? 'installa' : ready ? tab : 'benvenuto';
  const y = shown === key ? scrollY : 0;
  $('#view').replaceChildren(...(gate ? viewInstall() : ready ? VIEWS[tab]() : viewWelcome()).filter(Boolean));
  scrollTo(0, y);
  shown = key;
  const item = (id, icon, text, count = 0, what = '') => h('button', { 'aria-label': count ? `${text} (${count} ${what})` : null, 'aria-current': (tab === id || (id === 'altro' && ['categorie', 'ricorrenti'].includes(tab)) || (id === 'movimenti' && tab === 'cerca')) && 'page', onclick: () => { tab = id; render(); } }, h('span', {}, icon, count > 0 && h('i', { cls: 'badge' }, String(count))), text);
  $('#nav').hidden = !ready || gate;
  const due = L.dueRecurring(data.recurring, today()).length;
  $('#nav').replaceChildren(item('riepilogo', '📊', 'Riepilogo', due, 'da confermare'), item('movimenti', '🧾', 'Movimenti'),
    h('button', { cls: 'add', onclick: () => openTransaction(null) }, h('span', {}, '+'), 'Aggiungi'),
    item('budget', '🎯', 'Budget'), item('altro', '⚙️', 'Altro'));
}

/* ---------- Avvio ---------- */

async function startWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) location.reload(); });
  const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  const check = () => { if (reg.waiting && navigator.serviceWorker.controller) { waitingWorker = reg.waiting; if (data.accounts.length) render(); } };
  check();
  const follow = () => reg.installing?.addEventListener('statechange', check);
  follow();
  reg.addEventListener('updatefound', follow);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
}

systemDark.addEventListener('change', applyTheme);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || today() === lastDay) return;
  if (month === lastDay.slice(0, 7)) month = today().slice(0, 7);
  lastDay = today();
  if (data.accounts.length) render();
});

try {
  await reload();
  render();
} catch (e) {
  console.error(e);
  $('#view').replaceChildren(h('h1', {}, 'Archivio non disponibile'),
    h('p', { cls: 'card' }, 'Chiudi del tutto l’app e riaprila. Se usi la navigazione privata, passa a quella normale. Non eliminare l’icona: cancelleresti i dati.'));
}
startWorker().catch((e) => console.error(e));
