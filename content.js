(async () => {
  const send = m => chrome.runtime.sendMessage(m).catch(() => null);
  const cfg = await send({ t: 'config' });
  if (!cfg?.allowed) return;

  const pageId = crypto.randomUUID();
  const forms = new Map();      // path + form -> {path, form, fields, dirty}
  const secret = new WeakSet(); // fields that were ever type=password
  const SENSITIVE = /pass(word|wd|code)?\b|\bpwd|\bcvv|\bcvc|card ?(num|no\b)|\bcc ?(num|exp|csc)|\botp\b|token|secret|\bpin\b(?! ?code)|\bssn\b|aadh?aar|\bpan (no|num|card)|account ?(num|no\b)|api ?key|captcha/i;
  const PERSONAL = /email|phone|\btel\b|birth|\bdob\b|address|passport|salary|medical/i;
  const words = s => (s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.\[\]]+/g, ' ');
  const labelOf = el => ([...(el.labels || [])].map(l => {
    const c = l.cloneNode(true);
    c.querySelectorAll('input,select,textarea').forEach(n => n.remove());
    return c.textContent;
  }).join(' ') || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 100);

  function describe(el) {
    return { name: el.name || '', id: el.id || '', label: labelOf(el), type: el.type,
      test: el.dataset.testid || '', auto: el.getAttribute('autocomplete') || '',
      option: /radio|checkbox/.test(el.type) ? el.value : null };
  }
  function eligible(el) {
    if (!el.matches?.('input,textarea,select')) return false;
    if (el.type === 'password') secret.add(el);
    if (secret.has(el) || /^(password|hidden|file|submit|button|reset|image|search)$/.test(el.type)) return false;
    if (el.disabled || el.readOnly || el.closest('[data-formshield="off"]')) return false;
    const d = describe(el), text = words([d.name, d.id, d.label, d.auto].join(' '));
    if (SENSITIVE.test(text) || /cc-|one-time-code|password/.test(d.auto)) return false;
    return !cfg.excludedFields.some(x => text.toLowerCase().includes(words(x).toLowerCase()));
  }
  function luhn(v) {
    const n = v.replace(/[ -]/g, '');
    if (!/^\d{13,19}$/.test(n)) return false;
    return [...n].reverse().reduce((s, c, i) => s + (i % 2 ? (c * 2 > 9 ? c * 2 - 9 : c * 2) : +c), 0) % 10 === 0;
  }
  function formId(el) {
    const f = el.form;
    if (!f) return 'page';
    // getAttribute avoids clashes with inputs named "id" or "name".
    return f.getAttribute('id') || f.getAttribute('name') || f.getAttribute('aria-label') ||
      f.getAttribute('action') || 'form-' + [...document.forms].indexOf(f);
  }
  const valueOf = el => el.type === 'checkbox' ? el.checked
    : el.multiple && el.options ? [...el.selectedOptions].map(o => o.value) : el.value;

  function record(el) {
    if (!eligible(el) || (el.type === 'radio' && !el.checked)) return;
    const d = describe(el), form = formId(el), path = location.pathname;
    const key = path + '|' + form;
    if (!forms.has(key)) forms.set(key, { path, form, fields: new Map(), dirty: false });
    const entry = forms.get(key);
    const fieldKey = [d.name || d.id || d.test || d.label, d.type === 'checkbox' ? d.option : ''].join('|');
    const value = valueOf(el);
    if (typeof value === 'string' && luhn(value)) entry.fields.delete(fieldKey);
    else entry.fields.set(fieldKey, { ...d, value });
    entry.dirty = true;
  }
  function flush() {
    clearTimeout(timer);
    for (const e of forms.values()) {
      if (!e.dirty || !e.fields.size) continue;
      e.dirty = false;
      send({ t: 'save', pageId, path: e.path, form: e.form, title: document.title,
        fields: [...e.fields.values()] }).then(ok => { if (ok !== true) e.dirty = true; });
    }
  }
  let timer;
  function onEdit(ev) {
    const el = ev.composedPath()[0];
    if (!el.matches) return; // date pickers and widgets fire synthetic events
    record(el);
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }
  addEventListener('input', onEdit, true);
  addEventListener('change', e => { onEdit(e); flush(); }, true);
  addEventListener('focusout', flush, true);
  addEventListener('pagehide', flush);
  addEventListener('beforeunload', flush);
  document.addEventListener('visibilitychange', flush);
  setInterval(flush, Math.max(2, cfg.interval) * 1000);
  document.querySelectorAll('input[type=password]').forEach(el => secret.add(el));

  // ---------- matching and restoring ----------
  const fieldsNow = () => [...document.querySelectorAll('input,textarea,select')].filter(eligible);
  function match(saved, form, els) {
    const scored = els.map(el => {
      const d = describe(el);
      if (d.type !== saved.type || (saved.type !== 'select-one' && d.option !== saved.option &&
          /radio|checkbox/.test(saved.type))) return [el, 0];
      let score = 0;
      for (const [k, w] of [['id', 5], ['name', 5], ['test', 4], ['label', 3], ['auto', 1]])
        if (saved[k] && d[k] === saved[k]) score += w;
      if (score && formId(el) === form) score += 2;
      return [el, score];
    }).sort((a, b) => b[1] - a[1]);
    const [best, next] = scored;
    return best && best[1] >= 3 && best[1] !== next?.[1] ? best[0] : null; // skip ambiguous
  }
  function changedByUser(el) {
    if (el.type === 'radio')
      return fieldsNow().some(o => o.name === el.name && o.form === el.form && o.checked !== o.defaultChecked);
    if (el.type === 'checkbox') return el.checked !== el.defaultChecked;
    if (el.options) return [...el.options].some(o => o.selected !== o.defaultSelected) &&
      (el.multiple || el.selectedIndex !== 0 || [...el.options].some(o => o.defaultSelected));
    return el.value !== el.defaultValue && el.value !== '';
  }
  function apply(el, value) {
    const set = (prop, v) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), prop).set.call(el, v);
    if (el.type === 'radio') set('checked', true);
    else if (el.type === 'checkbox') set('checked', value === true);
    else if (el.options) {
      const want = [].concat(value);
      if (!want.every(v => [...el.options].some(o => o.value === v && !o.disabled))) return false;
      if (el.multiple) [...el.options].forEach(o => o.selected = want.includes(o.value));
      else set('value', value);
    } else {
      if (el.maxLength > 0 && value.length > el.maxLength) return false;
      const old = el.value;
      set('value', value);
      const v = el.validity;
      if ((value && el.value === '') || v.badInput || v.typeMismatch || v.patternMismatch ||
          v.rangeOverflow || v.rangeUnderflow) { set('value', old); return false; }
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    record(el);
    return true;
  }

  let pending = [], banner, scanning, lastPath;
  function restorePending() {
    const els = fieldsNow();
    pending = pending.filter(p => {
      const el = match(p.field, p.form, els);
      if (!el) return true; // later step: try again when it appears
      if (!changedByUser(el)) apply(el, p.field.value); // never overwrite newer input
      return false;
    });
    flush();
  }
  function restore(found) {
    pending = found.flatMap(r => r.fields.map(field => ({ form: r.form, field })));
    restorePending();
    banner?.remove();
  }
  function notify(found) {
    const n = found.reduce((s, r) => s + r.fields.length, 0);
    banner = document.createElement('div');
    const root = banner.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>div{position:fixed;right:16px;bottom:16px;width:280px;z-index:2147483647;
      background:#fff;color:#111;border:1px solid #ccc;border-radius:10px;padding:14px;
      box-shadow:0 4px 18px #0003;font:13px system-ui}button{margin:8px 6px 0 0;padding:6px 10px}</style>
      <div role="status"><b>Form Shield found a saved form!</b><br>
      Your previous form data is available for recovery. (${n} field(s))<br>
      <button id="r">Restore My Form</button><button id="d">Discard Backup</button>
      <button id="x" aria-label="Close">×</button></div>`;
    root.getElementById('r').onclick = () => restore(found);
    root.getElementById('d').onclick = () => {
      send({ t: 'discard', path: location.pathname, forms: found.map(r => r.form) });
      banner.remove();
    };
    root.getElementById('x').onclick = () => banner.remove();
    document.documentElement.append(banner);
  }
  async function check() {
    if (lastPath === location.pathname || !fieldsNow().length) return;
    lastPath = location.pathname;
    pending = [];
    banner?.remove();
    const found = await send({ t: 'find', path: lastPath, pageId });
    if (!found?.length) return;
    const sensitive = found.some(r => r.fields.some(f => PERSONAL.test(words(
      [f.type, f.name, f.id, f.label, f.auto].join(' ')))));
    if (found[0].forced) { if (confirm('Form Shield: restore saved data into this page?')) restore(found); }
    else if (cfg.autoRestore && !sensitive) restore(found);
    else if (cfg.notify) notify(found);
  }
  new MutationObserver(() => {
    clearTimeout(scanning);
    scanning = setTimeout(() => {
      document.querySelectorAll('input[type=password]').forEach(el => secret.add(el));
      check();
      if (pending.length) restorePending();
    }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
  check();
})();
