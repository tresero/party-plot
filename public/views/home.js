import { api, busy, crumbs, esc } from '/app.js';

export async function render(el) {
  crumbs();
  const series = await api('/api/series');
  el.innerHTML = `
    <h1>Series</h1>
    <div class="grid">${series.map((s) => `
      <a class="panel" href="#/series/${s.id}" style="text-decoration:none">
        <strong>${esc(s.title)}</strong>
        <div class="muted">${s.episodes} episode${s.episodes === 1 ? '' : 's'} · ${esc(s.aspect_ratio)}</div>
      </a>`).join('') || '<p class="muted">No series yet.</p>'}
    </div>
    <h2>New series</h2>
    <form class="row" id="new">
      <input name="title" placeholder="Title" required size="32">
      <select name="aspect_ratio"><option>9:16</option><option>16:9</option><option>1:1</option><option>3:4</option></select>
      <button>Create</button>
    </form>`;
  el.querySelector('#new').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    busy(f.querySelector('button'), async () => {
      const s = await api('/api/series', { title: f.title.value, aspect_ratio: f.aspect_ratio.value });
      location.hash = `#/series/${s.id}`;
    });
  };
}
