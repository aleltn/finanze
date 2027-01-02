// Archivio locale (IndexedDB). I dati non lasciano mai il telefono.
const NAME = 'finanze', VERSION = 4; // 2: movimenti ricorrenti, 3: limiti per categoria, 4: limiti tolti
const STORES = ['accounts', 'categories', 'transactions', 'recurring'];
let dbPromise = null;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      // Crea solo ciò che manca: i dati delle versioni precedenti restano dove sono
      const missing = (s) => !req.result.objectStoreNames.contains(s);
      for (const s of STORES.filter(missing)) req.result.createObjectStore(s, { keyPath: 'id' });
      if (!missing('budgets')) req.result.deleteObjectStore('budgets');
      if (missing('meta')) req.result.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

/** Esegue tutto in un'unica transazione: o riesce tutto, o non cambia nulla. */
async function run(mode, work, retry = true) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([...STORES, 'meta'], mode, { durability: 'strict' });
      let result;
      tx.oncomplete = () => resolve(typeof result === 'function' ? result() : result);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Operazione annullata'));
      try { result = work(tx); } catch (e) { tx.abort(); reject(e); }
    });
  } catch (e) {
    // iOS a volte chiude l'archivio mentre l'app è in secondo piano: si riapre e si riprova una volta.
    // Ripetere è innocuo, perché ogni elemento ha un codice proprio.
    if (retry && ['InvalidStateError', 'UnknownError'].includes(e?.name)) {
      dbPromise = null;
      return run(mode, work, false);
    }
    throw e;
  }
}

export function loadAll() {
  return run('readonly', (tx) => {
    const reqs = Object.fromEntries([...STORES, 'meta'].map((s) => [s, tx.objectStore(s).getAll()]));
    return () => ({
      accounts: reqs.accounts.result,
      categories: reqs.categories.result,
      transactions: reqs.transactions.result,
      recurring: reqs.recurring.result,
      meta: Object.fromEntries(reqs.meta.result.map((m) => [m.key, m.value])),
    });
  });
}

const putMeta = (tx, meta) => {
  for (const [key, value] of Object.entries(meta)) tx.objectStore('meta').put({ key, value });
};

/** changes: { put: {store: [elementi]}, del: {store: [id]}, meta: {chiave: valore} } */
export function save({ put = {}, del = {}, meta = {} }) {
  return run('readwrite', (tx) => {
    for (const [s, items] of Object.entries(put)) for (const x of items) tx.objectStore(s).put(x);
    for (const [s, ids] of Object.entries(del)) for (const id of ids) tx.objectStore(s).delete(id);
    putMeta(tx, meta);
  });
}

/** Sostituisce tutti i dati (ripristino del backup). */
export function replaceAll(data, meta) {
  return run('readwrite', (tx) => {
    for (const s of STORES) {
      tx.objectStore(s).clear();
      for (const x of data[s]) tx.objectStore(s).put(x);
    }
    putMeta(tx, meta);
  });
}
