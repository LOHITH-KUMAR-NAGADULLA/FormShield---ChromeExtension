const $ = id => document.getElementById(id);
const send = m => chrome.runtime.sendMessage(m);
const DEFAULTS = { enabled: true, autoRestore: false, notify: true, interval: 10,
  expiryDays: 7, excludedSites: [], excludedFields: [] };
let data = [];

function render() {
  const q = $('q').value.toLowerCase(), by = $('sort').value;
  const status = r => r.expires - Date.now() < 864e5 ? 'Expiring soon' : 'Available';
  const list = data
    .filter(r => (r.origin + r.title + r.form).toLowerCase().includes(q))
    .filter(r => !$('status').value || status(r) === $('status').value)
    .sort((a, b) => by === 'origin' ? a.origin.localeCompare(b.origin) : b[by] - a[by]);
  $('rows').replaceChildren(...list.map(r => {
    const tr = document.createElement('tr');
    for (const text of [new URL(r.origin).host, `${r.title || r.path} (${r.form})`, r.count,
      new Date(r.updated).toLocaleString(), status(r)]) tr.insertCell().textContent = text;
    const cell = tr.insertCell();
    for (const [label, t] of [['Restore', 'open'], ['Delete', 'delete']]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = async () => { await send({ t, id: r.id }); load(); };
      cell.append(b);
    }
    return tr;
  }));
  const kb = data.reduce((s, r) => s + r.bytes, 0) / 1024;
  $('usage').textContent = `${data.length} backup(s), ${kb.toFixed(1)} KB of encrypted data`;
}
async function load() { data = await send({ t: 'list' }) || []; render(); }

(async () => {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings };
  for (const [k, v] of Object.entries(s)) {
    const el = $(k);
    if (typeof v === 'boolean') el.checked = v;
    else el.value = Array.isArray(v) ? v.join('\n') : v;
  }
  $('save').onclick = async () => {
    const out = {};
    for (const [k, d] of Object.entries(DEFAULTS)) {
      const el = $(k);
      out[k] = typeof d === 'boolean' ? el.checked
        : Array.isArray(d) ? el.value.split('\n').map(x => x.trim().toLowerCase()).filter(Boolean)
        : Math.min(+el.max, Math.max(+el.min, +el.value || d));
    }
    await chrome.storage.local.set({ settings: out });
    $('msg').textContent = 'Saved';
    load();
  };
  $('q').oninput = $('status').onchange = $('sort').onchange = render;
  $('clear').onclick = async () => {
    if (confirm('Delete all saved form data?')) { await send({ t: 'clear' }); load(); }
  };
  load();
})();
