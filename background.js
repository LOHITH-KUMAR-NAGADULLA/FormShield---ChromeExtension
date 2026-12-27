const DEFAULTS = { enabled: true, autoRestore: false, notify: true, interval: 10,
  expiryDays: 7, excludedSites: [], excludedFields: [] };
const settings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings });

// IndexedDB lives in the extension origin, so websites cannot read it.
const dbp = new Promise((ok, no) => {
  const r = indexedDB.open('formshield', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('forms', { keyPath: 'id' });
    r.result.createObjectStore('keys');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function db(store, method, ...args) {
  const d = await dbp;
  return new Promise((ok, no) => {
    const tx = d.transaction(store, 'readwrite');
    const req = tx.objectStore(store)[method](...args);
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}

let keyPromise;
const getKey = () => keyPromise ||= (async () => {
  let key = await db('keys', 'get', 'aes');
  if (!key) {
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await db('keys', 'put', key, 'aes');
  }
  return key;
})();
async function encrypt(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await getKey(),
    new TextEncoder().encode(JSON.stringify(obj)));
  return { iv, data };
}
const decrypt = async ({ iv, data }) => JSON.parse(new TextDecoder().decode(
  await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await getKey(), data)));

async function all() {
  const { expiryDays } = await settings();
  const live = [];
  for (const r of await db('forms', 'getAll')) {
    if (Date.now() - r.updated > expiryDays * 864e5) await db('forms', 'delete', r.id);
    else live.push(r);
  }
  return live.sort((a, b) => b.updated - a.updated);
}

const excluded = (s, host) => s.excludedSites.some(x => host === x || host.endsWith('.' + x));

async function handle(msg, sender) {
  const s = await settings();
  const fromDashboard = sender.url?.startsWith(chrome.runtime.getURL(''));

  if (fromDashboard) {
    if (msg.t === 'list') {
      return (await all()).map(({ box, ...meta }) => ({ ...meta, bytes: box.data.byteLength,
        expires: meta.updated + s.expiryDays * 864e5 }));
    }
    if (msg.t === 'delete') return db('forms', 'delete', msg.id);
    if (msg.t === 'clear') return db('forms', 'clear');
    if (msg.t === 'open') {
      const r = await db('forms', 'get', msg.id);
      if (!r) return;
      const tab = await chrome.tabs.create({ url: 'about:blank' });
      await chrome.storage.session.set({ ['restore' + tab.id]: r.id });
      return chrome.tabs.update(tab.id, { url: r.origin + r.path });
    }
  }

  // Origin and path come from the browser, never from the page's message.
  const url = new URL(sender.url);
  const allowed = s.enabled && !excluded(s, url.hostname) && !sender.tab?.incognito;
  if (msg.t === 'config') return { ...s, allowed };
  if (!allowed) return [];
  const here = r => r.origin === url.origin && r.path === msg.path;

  if (msg.t === 'save') {
    const id = [url.origin, msg.path, msg.form, msg.pageId].join('|');
    const hash = JSON.stringify(msg.fields.map(f => [f.name, f.id, f.label, f.value]));
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(hash)))].join('.');
    const same = (await all()).filter(r => here(r) && r.form === msg.form && r.id !== id);
    // Drop identical duplicates and keep at most 5 versions per form.
    const stale = [...same.filter(r => r.digest === digest),
      ...same.filter(r => r.digest !== digest).slice(4)];
    for (const r of stale) await db('forms', 'delete', r.id);
    await db('forms', 'put', { id, digest, origin: url.origin, path: msg.path, form: msg.form,
      title: msg.title, count: msg.fields.length, updated: Date.now(),
      box: await encrypt(msg.fields) });
    return true;
  }
  if (msg.t === 'find') {
    const key = 'restore' + sender.tab.id;
    const wanted = (await chrome.storage.session.get(key))[key];
    const seen = new Set(), out = [];
    for (const r of await all()) {
      if (!here(r) || r.id.endsWith('|' + msg.pageId)) continue;
      if (wanted ? r.id !== wanted : seen.has(r.form)) continue;
      seen.add(r.form);
      out.push({ id: r.id, form: r.form, fields: await decrypt(r.box), forced: !!wanted });
    }
    if (out.length && wanted) await chrome.storage.session.remove(key);
    return out;
  }
  if (msg.t === 'discard') {
    for (const r of await all()) if (here(r) && msg.forms.includes(r.form)) await db('forms', 'delete', r.id);
    return true;
  }
}

let queue = Promise.resolve(); // serialise writes so older saves never win
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  queue = queue.then(() => handle(msg, sender)).then(reply,
    e => { console.error(e); reply(null); });
  return true;
});
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('expire', { periodInMinutes: 60 }));
chrome.alarms.onAlarm.addListener(() => all());
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
