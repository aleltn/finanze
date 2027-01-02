// Regole e calcoli dell'app. Nessun accesso a schermo o archivio: tutto è testabile.
// Gli importi sono SEMPRE centesimi interi.

export const APP_VERSION = '2.2.0';
export const BACKUP_FORMAT = 8; // 2: ricorrenti, 3: budget per categoria, 4: rate, 5: ogni 4 e 5 mesi, 6: piano mensile, 7: piano che parte dal mese dopo, 8: fondo su un conto a parte; i formati precedenti restano leggibili
export const BACKUP_APP = 'finanze-personali';
export const MAX_CENTS = 99_999_999_999; // 999.999.999,99 €

export const ACCOUNT_TYPES = {
  corrente: { label: 'Conto corrente', icon: '🏦' },
  contanti: { label: 'Contanti', icon: '💶' },
  prepagata: { label: 'Carta prepagata', icon: '💳' },
};

const cat = (id, name, icon, kind) => ({ id, name, icon, kind, archived: false });
export const DEFAULT_CATEGORIES = [
  cat('s-alimentari', 'Alimentari', '🛒', 'spesa'),
  cat('s-ristoranti', 'Ristoranti', '🍕', 'spesa'),
  cat('s-casa', 'Casa', '🏠', 'spesa'),
  cat('s-bollette', 'Bollette', '💡', 'spesa'),
  cat('s-trasporti', 'Trasporti', '🚌', 'spesa'),
  cat('s-salute', 'Salute', '💊', 'spesa'),
  cat('s-svago', 'Svago', '🎬', 'spesa'),
  cat('s-vestiti', 'Vestiti', '👕', 'spesa'),
  cat('s-abbonamenti', 'Abbonamenti', '🔁', 'spesa'),
  cat('s-regali', 'Regali', '🎁', 'spesa'),
  cat('s-commissioni', 'Commissioni', '🧾', 'spesa'),
  cat('s-altro', 'Altro', '📦', 'spesa'),
  cat('e-stipendio', 'Stipendio', '💼', 'entrata'),
  cat('e-rimborsi', 'Rimborsi', '↩️', 'entrata'),
  cat('e-regali', 'Regali', '🎁', 'entrata'),
  cat('e-altro', 'Altro', '➕', 'entrata'),
];

/* ---------- Importi ---------- */

/** "1.234,56" -> 123456. Restituisce null se il testo non è un importo valido. */
export function parseEuro(text) {
  let s = String(text ?? '').replace(/[\s€\u00a0]/g, '').replace(/^\u2212/, '-');
  let sign = 1;
  if (/^[+-]/.test(s)) { if (s[0] === '-') sign = -1; s = s.slice(1); }
  if (!s.includes(',') && /^\d+\.\d{1,2}$/.test(s)) s = s.replace('.', ','); // tastiera non italiana
  const m = /^(\d+|\d{1,3}(?:\.\d{3})+)?(?:,(\d{0,2}))?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  const cents = Number((m[1] || '0').replace(/\./g, '') + (m[2] || '').padEnd(2, '0'));
  if (cents > MAX_CENTS) return null;
  return cents === 0 ? 0 : sign * cents;
}

const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** 123456 -> "1.234,56 €" */
export function formatEuro(cents, { plus = false } = {}) {
  const a = Math.abs(cents);
  const sign = cents < 0 ? '−' : plus && cents > 0 ? '+' : '';
  return `${sign}${group(Math.trunc(a / 100))},${String(a % 100).padStart(2, '0')}\u00a0€`;
}

/** 123456 -> "1234,56" (per i campi modificabili) */
export const centsToInput = (c) =>
  `${Math.trunc(Math.abs(c) / 100)},${String(Math.abs(c) % 100).padStart(2, '0')}`;

/** Effetto di un tasto del tastierino sull'importo digitato. */
export function pressKey(value, key) {
  if (key === 'back') return value.slice(0, -1);
  if (key === ',') return value.includes(',') ? value : (value || '0') + ',';
  if (value === '0') value = '';
  const [int, dec] = value.split(',');
  if (dec !== undefined ? dec.length >= 2 : int.length >= 9) return value;
  return value + key;
}

/* ---------- Date (testo AAAA-MM-GG, senza fusi orari) ---------- */

const pad = (n) => String(n).padStart(2, '0');
export const toISODate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const formatDate = (iso) => iso.split('-').reverse().join('/');
export const daysInMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
export function isValidDate(iso) {
  const m = typeof iso === 'string' && /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso);
  if (!m || +m[1] < 1900 || +m[2] < 1 || +m[2] > 12) return false;
  return +m[3] >= 1 && +m[3] <= daysInMonth(iso.slice(0, 7));
}
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio',
  'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
export const monthName = (ym) => MONTHS[Number(ym.slice(5)) - 1];
export const monthLabel = (ym) => `${monthName(ym)} ${ym.slice(0, 4)}`;

/* ---------- Movimenti ---------- */

/** Controlla un movimento; restituisce il messaggio d'errore oppure null. */
export function validateTransaction(t, accounts, categories, today = null) {
  const acc = (id) => accounts.some((a) => a.id === id);
  if (!['spesa', 'entrata', 'trasferimento'].includes(t.type)) return 'Tipo di movimento non valido.';
  if (!Number.isSafeInteger(t.amountCents) || t.amountCents <= 0) return 'Inserisci un importo maggiore di zero.';
  if (t.amountCents > MAX_CENTS) return 'Importo troppo grande.';
  if (!isValidDate(t.date)) return 'Data non valida.';
  if (today && t.date > today) return 'La data non può essere nel futuro.';
  if (!acc(t.accountId)) return 'Scegli il conto.';
  if (t.type === 'trasferimento') {
    if (!acc(t.toAccountId)) return 'Scegli il conto di destinazione.';
    if (t.toAccountId === t.accountId) return 'Scegli due conti diversi.';
  } else if (!categories.some((c) => c.id === t.categoryId && c.kind === t.type)) {
    return 'Scegli una categoria.';
  }
  return null;
}

/** Saldo di ogni conto (Map id -> centesimi), eventualmente fino a una certa data inclusa. */
export function accountBalances(accounts, transactions, upTo = null) {
  const b = new Map(accounts.map((a) => [a.id, a.initialCents]));
  const add = (id, c) => b.set(id, b.get(id) + c);
  for (const t of transactions) {
    if (upTo && t.date > upTo) continue;
    add(t.accountId, t.type === 'entrata' ? t.amountCents : -t.amountCents);
    if (t.type === 'trasferimento') add(t.toAccountId, t.amountCents);
  }
  return b;
}
export const totalBalance = (balances) => [...balances.values()].reduce((s, c) => s + c, 0);

/** Entrate, spese e spese per categoria nel mese; i trasferimenti sono esclusi. */
export function monthSummary(transactions, ym, upToDay = 31) {
  const r = { income: 0, expense: 0, net: 0, byCategory: new Map() };
  for (const t of transactions) {
    if (t.date.slice(0, 7) !== ym || Number(t.date.slice(8)) > upToDay) continue;
    if (t.type === 'entrata') r.income += t.amountCents;
    if (t.type === 'spesa') {
      r.expense += t.amountCents;
      r.byCategory.set(t.categoryId, (r.byCategory.get(t.categoryId) || 0) + t.amountCents);
    }
  }
  r.net = r.income - r.expense;
  return r;
}

/** Mese scelto e mese precedente. Se il mese è in corso si confronta lo stesso periodo (1–oggi). */
export function compareMonths(transactions, ym, today) {
  const prev = addMonths(ym, -1);
  const day = Number(today.slice(8));
  const partial = ym === today.slice(0, 7) && day < daysInMonth(ym) && day < daysInMonth(prev);
  const current = monthSummary(transactions, ym);
  const previous = monthSummary(transactions, prev, partial ? day : 31);
  const ids = new Set([...current.byCategory.keys(), ...previous.byCategory.keys()]);
  const categories = [...ids].map((id) => ({
    id, cents: current.byCategory.get(id) || 0, prevCents: previous.byCategory.get(id) || 0,
  })).sort((a, b) => b.cents - a.cents || b.prevCents - a.prevCents);
  const name = monthName(prev);
  const label = !partial ? name : day === 1 ? `1 ${name}` : `1–${day} ${name}`;
  return { current, previous, categories, label };
}

/** Movimenti dal più recente. */
export const sortTransactions = (list) =>
  [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));

/* ---------- Ricorrenti ---------- */
// total: numero di rate (null o assente = continuo). done: rate già pagate o saltate.
// nextDate: prossima scadenza. day: giorno del mese voluto (31 = ultimo giorno nei mesi più corti).

export const FREQUENCIES = {
  settimanale: { label: 'Ogni settimana', days: 7 },
  quindicinale: { label: 'Ogni 2 settimane', days: 14 },
  mensile: { label: 'Ogni mese', months: 1 },
  bimestrale: { label: 'Ogni 2 mesi', months: 2 },
  trimestrale: { label: 'Ogni 3 mesi', months: 3 },
  quadrimestrale: { label: 'Ogni 4 mesi', months: 4 },
  cinquemesi: { label: 'Ogni 5 mesi', months: 5 },
  semestrale: { label: 'Ogni 6 mesi', months: 6 },
  annuale: { label: 'Ogni anno', months: 12 },
};

export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** La scadenza successiva a nextDate. */
export function followingDate({ nextDate, freq, day }) {
  const { days, months } = FREQUENCIES[freq];
  if (days) return addDays(nextDate, days);
  const ym = addMonths(nextDate.slice(0, 7), months);
  return `${ym}-${pad(Math.min(day, daysInMonth(ym)))}`;
}
export const advance = (r) => ({ ...r, nextDate: followingDate(r), ...(r.total && { done: r.done + 1 }) });
export const isFinished = (r) => Boolean(r.total) && r.done >= r.total;
export const isActive = (r) => !r.paused && !isFinished(r);
export const installmentLabel = (r) => (r.total ? `rata ${Math.min(r.done + 1, r.total)} di ${r.total}` : '');
export const plannedNote = (r) => (r.total ? `${r.note} (${installmentLabel(r)})` : r.note);
/** Quanto resta da pagare di un acquisto a rate (0 se continuo). */
export const remainingCents = (r) => (r.total ? Math.max(0, r.total - r.done) * r.amountCents : 0);

/** Salta le scadenze passate quando si riattiva un ricorrente sospeso. Le rate no: restano da pagare. */
export function skipPast(r, today) {
  if (r.total) return r;
  while (r.nextDate < today) r = advance(r);
  return r;
}

/** Ricorrenti da confermare, dal più vecchio; `more` conta le ulteriori scadenze arretrate. */
export function dueRecurring(recurring, today) {
  return recurring.filter((r) => isActive(r) && r.nextDate <= today)
    .sort((a, b) => (a.nextDate < b.nextDate ? -1 : a.nextDate > b.nextDate ? 1 : a.createdAt - b.createdAt))
    .map((rec) => {
      let more = 0;
      for (let r = advance(rec); !isFinished(r) && r.nextDate <= today && more < 99; r = advance(r)) more++;
      return { rec, more };
    });
}

/**
 * Pagamenti ricorrenti (solo spese) di un mese: quelli già confermati più quelli previsti.
 * Nel mese in corso sono compresi anche gli arretrati dei mesi precedenti.
 */
export function recurringMonth(recurring, transactions, ym, today) {
  const items = transactions.filter((t) => t.recurringId && t.type === 'spesa' && t.date.startsWith(ym))
    .map((t) => ({ date: t.date, note: t.note, cents: t.amountCents, categoryId: t.categoryId, paid: true }));
  const start = `${ym}-01`, end = `${ym}-${daysInMonth(ym)}`, isNow = ym === today.slice(0, 7);
  for (let r of recurring.filter((x) => x.type === 'spesa' && isActive(x))) {
    for (; !isFinished(r) && r.nextDate <= end; r = advance(r)) {
      if (isNow || r.nextDate >= start) items.push({ date: r.nextDate, note: plannedNote(r), cents: r.amountCents, categoryId: r.categoryId, paid: false });
    }
  }
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const sum = (paid) => items.reduce((s, i) => (i.paid === paid ? s + i.cents : s), 0);
  return { items, paid: sum(true), due: sum(false), total: sum(true) + sum(false) };
}

/** Ricorrenti con una scadenza proprio nel giorno indicato (serve per "In arrivo domani"). */
export function dueOn(recurring, date) {
  return recurring.filter(isActive).map((r) => {
    while (!isFinished(r) && r.nextDate < date) r = advance(r);
    return r;
  }).filter((r) => !isFinished(r) && r.nextDate === date);
}

export function validateRecurring(r, accounts, categories) {
  if (typeof r.note !== 'string' || !r.note) return 'Scrivi una descrizione.';
  if (!Object.hasOwn(FREQUENCIES, r.freq)) return 'Scegli ogni quanto si ripete.';
  if (!Number.isInteger(r.day) || r.day < 1 || r.day > 31) return 'Giorno non valido.';
  if (r.total != null) {
    if (!Number.isInteger(r.total) || r.total < 1 || r.total > 360) return 'Il numero di rate deve essere tra 1 e 360.';
    if (!Number.isInteger(r.done) || r.done < 0 || r.done > r.total) return 'Le rate già pagate non possono superare il totale.';
  }
  return validateTransaction({ ...r, date: r.nextDate }, accounts, categories);
}

/* ---------- Piano mensile ---------- */
// plan: { start, baseCategoryId, fundAccountId, rules: [{ from, base, save, cap }] }
// Ogni regola vale dal suo mese in poi, così i mesi passati conservano la loro.
// Il fondo è il saldo di un conto a parte: ciò che si spende o si incassa lì non tocca il Libero.
// Una volta al mese ci si sposta il risparmio, più extra e avanzo (o meno lo sforo) dei mesi chiusi.
// L'entrata fissa che arriva in un mese vale per quello dopo: per questo il piano parte dal mese successivo a quello in cui lo si crea.

export const REFUND_CATEGORY = 'e-rimborsi';
export const ruleFor = (plan, ym) => plan.rules.findLast((r) => r.from <= ym) || plan.rules[0];

/** I primi piani partivano dal mese in corso, con un aiuto iniziale (boost): ora partono dal mese dopo, senza aiuto. */
export function upgradePlan(plan) {
  if (!plan || !('boost' in plan)) return plan;
  const { boost, ...rest } = plan;
  return { ...rest, fundAccountId: null, start: addMonths(plan.start, 1) };
}

/** Nuove regole valide da `ym` in poi. */
export function setRule(plan, ym, rule) {
  return { ...plan, rules: [...plan.rules.filter((r) => r.from < ym), { from: ym, ...rule }] };
}

/** Un mese del piano. Gli impegni sono i ricorrenti di spesa (abbonamenti e rate), pagati o ancora previsti. */
export function planMonth(plan, transactions, recurring, ym, today) {
  const { base, save, cap } = ruleFor(plan, ym);
  const r = { ym, base, save, cap, extraSaved: 0, extraFree: 0, refunds: 0,
    paid: 0, due: 0, spent: 0, fundSpent: 0, baseReceived: 0, moved: 0 };
  const fundId = plan.fundAccountId;
  for (const t of transactions) {
    if (!t.date.startsWith(ym)) continue;
    if (t.type === 'trasferimento' && fundId) r.moved += (t.toAccountId === fundId ? t.amountCents : 0) - (t.accountId === fundId ? t.amountCents : 0);
    if (t.type === 'spesa') r[fundId && t.accountId === fundId ? 'fundSpent' : t.recurringId ? 'paid' : 'spent'] += t.amountCents;
    if (t.type !== 'entrata' || (fundId && t.accountId === fundId)) continue;
    if (t.categoryId === plan.baseCategoryId) r.baseReceived += t.amountCents;
    else if (t.categoryId === REFUND_CATEGORY) r.refunds += t.amountCents;
    else {
      const half = Math.floor(t.amountCents / 2); // il centesimo dispari va al Libero
      r.extraSaved += half; r.extraFree += t.amountCents - half;
    }
  }
  // Nei mesi chiusi non c'è più nulla "da pagare": gli arretrati pesano sul mese in corso
  if (ym >= today.slice(0, 7)) r.due = recurringMonth(recurring.filter((x) => !fundId || x.accountId !== fundId), [], ym, today).due;
  r.commitments = r.paid + r.due;
  r.free = r.base + r.refunds + r.extraFree - r.save - r.commitments;
  r.left = r.free - r.spent;
  return r;
}

/**
 * Situazione di oggi, o null se il piano non è ancora partito.
 * awaited: entrata fissa di questo mese non ancora arrivata. ready: già arrivata per il mese prossimo.
 * toMove: quanto spostare ora sul conto del fondo; negativo se lo sforo supera il risparmio (si recupera nei mesi dopo).
 * Conta tutto ciò che è già stato spostato, quindi ricariche anticipate, parziali o saltate si pareggiano da sole.
 */
export function planStatus(plan, accounts, transactions, recurring, today) {
  const cur = today.slice(0, 7);
  if (cur < plan.start) return null;
  let ready = Math.min(planMonth(plan, transactions, [], addMonths(plan.start, -1), today).baseReceived, ruleFor(plan, plan.start).base);
  let month, awaited = 0, toMove = 0, carried = 0, extra = 0;
  for (let ym = plan.start; ym <= cur; ym = addMonths(ym, 1)) {
    if (month) { carried = month.left; extra = month.extraSaved; toMove += carried + extra; }
    month = planMonth(plan, transactions, recurring, ym, today);
    toMove += month.save - month.moved;
    const missing = Math.max(0, month.base - ready);
    awaited = Math.max(0, missing - month.baseReceived);
    ready = Math.max(0, month.baseReceived - missing);
  }
  const fund = plan.fundAccountId ? accountBalances(accounts, transactions).get(plan.fundAccountId) ?? 0 : null;
  // other: differenze rimaste da prima del mese scorso (ricariche saltate o fatte in più)
  return { month, fund, toMove, carried, extra, other: toMove + month.moved - month.save - carried - extra, ready, awaited,
    daysLeft: daysInMonth(cur) - Number(today.slice(8)) + 1 };
}

const validPlan = (p, categories, accounts) => Boolean(p && isValidDate(`${p.start}-01`)
  && categories.some((c) => c.id === p.baseCategoryId && c.kind === 'entrata') && Array.isArray(p.rules) && p.rules.length
  && p.rules.every((r, i) => r && isValidDate(`${r.from}-01`) && [r.base, r.save, r.cap].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_CENTS)
    && (i === 0 || p.rules[i - 1].from < r.from)) && (p.fundAccountId == null || accounts.some((a) => a.id === p.fundAccountId)));

/* ---------- Ricerca ---------- */

export const PERIODS = { tutto: 'Sempre', mese: 'Questo mese', scorso: 'Mese scorso', tre: 'Ultimi 3 mesi', anno: 'Quest’anno', date: 'Scegli le date' };
export const NO_FILTER = { text: '', type: '', accountId: '', categoryId: '', period: 'tutto', from: '', to: '', min: null, max: null };

/** Prima e ultima data del periodo scelto (testo vuoto = nessun limite). */
export function periodRange(f, today) {
  const ym = today.slice(0, 7);
  const whole = (a, b) => [`${a}-01`, `${b}-${daysInMonth(b)}`];
  switch (f.period) {
    case 'mese': return whole(ym, ym);
    case 'scorso': return whole(addMonths(ym, -1), addMonths(ym, -1));
    case 'tre': return whole(addMonths(ym, -2), ym); // mese in corso e i due precedenti
    case 'anno': return [`${ym.slice(0, 4)}-01-01`, `${ym.slice(0, 4)}-12-31`];
    case 'meseScelto': // un mese preciso, aperto dal riepilogo
    case 'date': return [f.from, f.to];
    default: return ['', ''];
  }
}

const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'").toLocaleLowerCase('it');

/** Movimenti che rispettano tutti i filtri. Maiuscole e accenti non contano; ogni parola deve comparire. */
export function filterTransactions(transactions, f, accounts, categories, today) {
  const names = new Map([...accounts, ...categories].map((x) => [x.id, x.name]));
  const words = plain(f.text).split(/\s+/).filter((w) => w && w !== '€');
  const [from, to] = periodRange(f, today);
  return transactions.filter((t) => {
    if (f.type && t.type !== f.type) return false;
    if (f.accountId && t.accountId !== f.accountId && t.toAccountId !== f.accountId) return false;
    if (f.categoryId && t.categoryId !== f.categoryId) return false;
    if ((from && t.date < from) || (to && t.date > to)) return false;
    if (f.min !== null && t.amountCents < f.min) return false;
    if (f.max !== null && t.amountCents > f.max) return false;
    if (!words.length) return true;
    const text = plain([t.note, names.get(t.accountId), names.get(t.toAccountId), names.get(t.categoryId),
      t.type === 'trasferimento' && t.type].filter(Boolean).join(' '));
    const amount = centsToInput(t.amountCents); // "12" e "12,5" trovano 12,50 €
    return words.every((w) => text.includes(w) || (/^\d[\d.,]*$/.test(w) && amount.startsWith(w.replace(/\.(?=\d{3})/g, '').replace('.', ','))));
  });
}

/** Totali dei movimenti trovati; i trasferimenti non contano. */
export function totals(transactions) {
  const sum = (type) => transactions.reduce((s, t) => (t.type === type ? s + t.amountCents : s), 0);
  return { income: sum('entrata'), expense: sum('spesa') };
}

/* ---------- Categorie ---------- */

/** Controlla nome e icona; restituisce il messaggio d'errore oppure null. */
export function validateCategory(c, categories) {
  if (!c.name) return 'Scrivi un nome per la categoria.';
  if (!c.icon) return 'Scegli un’icona.';
  const same = (x) => x.id !== c.id && x.kind === c.kind && x.name.toLocaleLowerCase('it') === c.name.toLocaleLowerCase('it');
  const twin = categories.find(same);
  if (twin) return twin.archived ? 'Esiste già tra le archiviate: puoi riattivarla.' : 'Esiste già una categoria con questo nome.';
  return null;
}

/** Categorie da salvare per spostare `id` di un posto più in alto (vuoto se è già la prima). */
export function moveCategoryUp(categories, id) {
  const c = categories.find((x) => x.id === id);
  const before = categories.filter((x) => x.kind === c.kind && !x.archived && x.order < c.order)
    .sort((a, b) => b.order - a.order)[0];
  return before ? [{ ...c, order: before.order }, { ...before, order: c.order }] : [];
}

/** Il primo simbolo del testo, contando come uno solo anche le emoji composte. */
export const firstSymbol = (text) => [...new Intl.Segmenter('it').segment(text.trim())][0]?.segment || '';

/* ---------- Backup ---------- */

async function checksum(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createBackup({ accounts, categories, transactions, recurring = [], settings }, now) {
  const data = { accounts, categories, transactions, recurring, settings };
  return JSON.stringify({
    app: BACKUP_APP, format: BACKUP_FORMAT, appVersion: APP_VERSION, exportedAt: now,
    checksum: await checksum(data), data,
  }, null, 1);
}

/** Legge e controlla TUTTO il file. Se qualcosa non va lancia un errore: nessun dato viene toccato. */
export async function readBackup(text) {
  const bad = (why) => { throw new Error(why); };
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const str = (x) => typeof x === 'string' && x.length > 0;
  let f;
  try { f = JSON.parse(text); } catch { bad('Il file non è un backup leggibile: è incompleto o di un altro tipo.'); }
  if (!isObj(f) || f.app !== BACKUP_APP) bad('Questo file non è un backup di Finanze.');
  if (!Number.isInteger(f.format) || f.format < 1) bad('Versione del backup non riconosciuta.');
  if (f.format > BACKUP_FORMAT) bad('Il backup viene da una versione più recente: aggiorna prima l’app.');
  let d = f.data;
  if (!isObj(d) || !isObj(d.settings) || !Number.isSafeInteger(f.exportedAt)) bad('Il backup è incompleto.');
  if (f.checksum !== await checksum(d)) bad('Il backup è danneggiato o è stato modificato.');
  if (f.format < 2) d = { ...d, recurring: [] };
  if (f.format < 6) { const { budgets, ...rest } = d; d = rest; } // i vecchi limiti per categoria non servono più
  for (const k of ['accounts', 'categories', 'transactions', 'recurring']) {
    if (!Array.isArray(d[k]) || !d[k].every((x) => isObj(x) && str(x.id))) bad('Il backup è incompleto.');
    if (new Set(d[k].map((x) => x.id)).size !== d[k].length) bad('Il backup contiene elementi doppi.');
  }
  if (!d.accounts.length) bad('Il backup non contiene conti.');
  for (const a of d.accounts) {
    if (!str(a.name) || !Object.hasOwn(ACCOUNT_TYPES, a.type) || !Number.isSafeInteger(a.initialCents)) {
      bad('Il backup contiene un conto non valido.');
    }
  }
  for (const c of d.categories) {
    if (!str(c.name) || !['spesa', 'entrata'].includes(c.kind)) bad('Il backup contiene una categoria non valida.');
  }
  for (const t of d.transactions) {
    const err = validateTransaction(t, d.accounts, d.categories);
    if (err || typeof t.note !== 'string' || !Number.isSafeInteger(t.createdAt)) {
      bad(`Il backup contiene un movimento non valido. ${err || ''}`.trim());
    }
  }
  for (const r of d.recurring) {
    const err = validateRecurring(r, d.accounts, d.categories);
    if (err || !Number.isSafeInteger(r.createdAt)) bad(`Il backup contiene un ricorrente non valido. ${err || ''}`.trim());
  }
  if (d.settings.plan?.start && isValidDate(`${d.settings.plan.start}-01`)) d.settings.plan = upgradePlan(d.settings.plan);
  if (d.settings.plan != null && !validPlan(d.settings.plan, d.categories, d.accounts)) bad('Il backup contiene un piano mensile non valido.');
  return { data: d, exportedAt: f.exportedAt };
}

export const DAY = 86_400_000;
/** true se ci sono modifiche non salvate in un backup da almeno `days` giorni. */
export function needsBackup({ lastBackupAt, lastChangeAt, firstUseAt, snoozedUntil = 0, days = 14 }, now) {
  if (!lastChangeAt || now < snoozedUntil) return false;
  if (lastBackupAt && lastChangeAt <= lastBackupAt) return false;
  return now - (lastBackupAt || firstUseAt || lastChangeAt) >= days * DAY;
}
