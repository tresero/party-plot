// Hash router + shared helpers. Views live in /views and export render(el, ...params).
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n) => (n == null ? '—' : '$' + Number(n).toFixed(2));
export const pad = (n) => String(n).padStart(2, '0');
export const media = (p) => '/media/' + p.split('/').map(encodeURIComponent).join('/');

export async function api(url, body, method) {
  const res = await fetch(url, body !== undefined || method ? { method: method ?? 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(t.timer);
  t.timer = setTimeout(() => (t.style.display = 'none'), 7000);
}

// Runs an async action from a button, disabling it meanwhile and surfacing errors.
export async function busy(button, fn) {
  button.disabled = true;
  try { return await fn(); } catch (err) { toast(err.message); } finally { button.disabled = false; }
}

export const readFileAsDataUrl = (file) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(file); });

export function crumbs(...parts) {
  document.getElementById('crumbs').innerHTML = parts.map(([label, href]) => (href ? `<a href="${href}">${esc(label)}</a>` : esc(label))).join(' › ');
}

const ROUTES = [
  [/^#?\/?$/, 'home'],
  [/^#\/series\/(\d+)$/, 'series'],
  [/^#\/series\/(\d+)\/library$/, 'library'],
  [/^#\/episode\/(\d+)$/, 'episode'],
];

let cleanup = null;
async function route() {
  cleanup?.();
  cleanup = null;
  const view = document.getElementById('view');
  for (const [re, name] of ROUTES) {
    const m = re.exec(location.hash);
    if (!m) continue;
    view.innerHTML = '<p class="muted">Loading…</p>';
    const mod = await import(`/views/${name}.js`);
    try { cleanup = (await mod.render(view, ...m.slice(1))) ?? null; } catch (err) { view.innerHTML = `<p>${esc(err.message)}</p>`; }
    return;
  }
  view.innerHTML = '<p>Not found</p>';
}
addEventListener('hashchange', route);
route();
