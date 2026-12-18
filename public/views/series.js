import { api, busy, crumbs, esc, money, pad } from '/app.js';

export async function render(el, id) {
  const [{ series, episodes }, stats] = await Promise.all([api(`/api/series/${id}`), api(`/api/series/${id}/stats`)]);
  crumbs([series.title]);
  el.innerHTML = `
    <h1>${esc(series.title)} <span class="muted">${esc(series.aspect_ratio)}</span></h1>
    <div class="tabs"><a class="active" href="#/series/${id}">Episodes</a><a href="#/series/${id}/library">Library</a></div>
    <table>
      <tr><th>Episode</th><th>Title</th><th>Clips</th><th>Clips with a keeper</th><th>Spent</th></tr>
      ${episodes.map((e) => `<tr>
        <td><a href="#/episode/${e.id}">E${pad(e.number)}</a></td><td><a href="#/episode/${e.id}">${esc(e.title)}</a></td>
        <td>${e.clips}</td><td>${e.clips_kept} / ${e.clips}</td><td>${money(e.spent)}</td></tr>`).join('')}
    </table>
    ${episodes.length ? '' : '<p class="muted">No episodes yet. Import a script below.</p>'}

    <h2>Import script</h2>
    <p class="muted">Paste reading copy (SERIES — EPISODE N: TITLE, CAST, CLIP blocks). New cast and locations go into the library.
      Re-importing the same episode number updates its clips and keeps their takes.</p>
    <textarea id="script" style="min-height:220px" placeholder="THE VELVET DEBT — EPISODE 3: CASH ON THE TABLE&#10;…"></textarea>
    <div class="row" style="margin-top:8px"><button id="import">Import</button></div>

    <h2>Cost per kept take, by model</h2>
    ${stats.length ? `<table><tr><th>Model</th><th>Takes</th><th>Kept</th><th>Spent</th><th>Per kept</th></tr>
      ${stats.map((s) => `<tr><td>${esc(s.model)}</td><td>${s.takes}</td><td>${s.kept}</td><td>${money(s.spent)}</td><td>${money(s.cost_per_kept)}</td></tr>`).join('')}</table>`
      : '<p class="muted">Nothing generated yet.</p>'}`;

  el.querySelector('#import').onclick = (e) =>
    busy(e.target, async () => {
      const { episode_id } = await api(`/api/series/${id}/import`, { script: el.querySelector('#script').value });
      location.hash = `#/episode/${episode_id}`;
    });
}
