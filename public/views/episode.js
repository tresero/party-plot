import { api, busy, crumbs, esc, media, money, pad } from '/app.js';

const MAX = 3;
// Model picks are per browser and shared by every clip: pick once, generate clip after clip.
const loadPicks = () => JSON.parse(localStorage.getItem('videoPicks') ?? '[{"model":"alibaba/happywan","resolution":"720p"}]');
const savePicks = (p) => localStorage.setItem('videoPicks', JSON.stringify(p));

// Same rule as the server: the script's target length, snapped to what the model can make.
const snap = (m, target) => {
  const ds = (m?.durations ?? []).filter((d) => d > 0);
  return ds.length && target ? ds.reduce((b, d) => (Math.abs(d - target) < Math.abs(b - target) ? d : b)) : null;
};
const short = (models, id) => models.find((m) => m.id === id)?.name ?? id;

function toolbar(models, picks) {
  const opts = (sel) => '<option value="">+ model</option>' + models.map((m) =>
    `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${m.recommended ? '★ ' : ''}${esc(m.name)}</option>`).join('');
  const res = (m, sel) => (m?.resolutions ?? []).map((r) => `<option ${r === sel ? 'selected' : ''}>${esc(r)}</option>`).join('');
  const pickers = picks.map((p, i) => {
    const m = models.find((x) => x.id === p.model);
    return `<span class="model-pick" data-i="${i}"><select class="pm">${opts(p.model)}</select>${m?.resolutions ? `<select class="pr">${res(m, p.resolution)}</select>` : ''}</span>`;
  }).join('');
  const add = picks.length < MAX ? `<span class="model-pick" data-i="${picks.length}"><select class="pm">${opts('')}</select></span>` : '';
  const prices = picks.map((p) => {
    const m = models.find((x) => x.id === p.model);
    return m ? `${esc(m.name)}: ${Object.entries(m.pricing).slice(0, 2).map(([k, v]) => `${esc(k)} $${esc(v)}`).join(', ')}` : '';
  }).join(' · ');
  return `<div class="row">${pickers}${add}<span class="muted">${prices}</span></div>`;
}

function takeCard(t, models) {
  const cls = t.kept === true ? 'kept' : t.kept === false ? 'rejected' : '';
  const body = t.status === 'completed'
    ? `<video src="${media(t.video_path)}" controls preload="metadata" playsinline></video>`
    : `<div class="wait ${t.status}">${esc(t.status === 'failed' ? t.error : t.status.replace('_', ' ') + '…')}</div>`;
  const p = t.params ?? {};
  const review = t.status === 'completed' ? `
      <button class="ghost ${t.kept === true ? 'on' : ''}" data-act="keep" data-take="${t.id}">Keep</button>
      <button class="ghost ${t.kept === false ? 'off' : ''}" data-act="reject" data-take="${t.id}">Reject</button>` : '';
  return `<div class="take ${cls}">${body}
    <div class="meta"><strong style="color:var(--text)">v${t.version}</strong><span>${esc(short(models, t.model))}</span><span>${money(t.cost)}</span></div>
    <div class="meta"><span>${[p.duration && p.duration + 's', p.resolution].filter(Boolean).join(' · ')}${t.inputs?.first_frame ? ' · continues' : ''}</span><span>${t.inputs?.images?.length ?? 0} refs</span></div>
    <div class="row">${review}<button class="ghost" data-act="retry" data-take="${t.id}" title="Same request again, as a new version">Again</button></div></div>`;
}

function clipSection(c, elements, models, picks) {
  const chips = elements.map((e) => {
    const img = e.images.find((i) => i.is_primary) ?? e.images[0];
    return `<button class="chip ${c.element_ids.includes(e.id) ? 'on' : ''}" data-el="${e.id}" title="${esc(e.kind)}${img ? '' : ' · no image yet'}">
      ${img ? `<img src="${media(img.path)}">` : '<span class="dot"></span>'}${esc(e.name)}</button>`;
  }).join(' ');
  const lengths = picks.map((p) => {
    const m = models.find((x) => x.id === p.model);
    const s = snap(m, c.duration);
    return m ? `${esc(m.name)}${s ? ' ' + s + 's' : ''}` : '';
  }).join(' · ');
  const cont = c.number > 1 ? `<label class="muted"><input type="checkbox" class="cont"> start from the previous clip's last frame</label>` : '';
  return `<div class="clip-head">
      <h3><span class="num">C${pad(c.number)}</span><input class="title" value="${esc(c.title)}" style="font-size:16px;font-weight:600;background:transparent;border-color:transparent;width:70%"></h3>
      <span class="muted">${c.duration ? `target ${c.duration}s` : ''}</span></div>
    <div class="row" style="margin:10px 0">${chips || '<span class="muted">Library is empty.</span>'}</div>
    <details><summary class="muted">Prompt</summary><textarea class="prompt" style="min-height:180px;margin-top:6px">${esc(c.prompt)}</textarea></details>
    <div class="row" style="margin-top:10px">
      <button class="gen" ${picks.length ? '' : 'disabled'}>Generate ${picks.length > 1 ? `${picks.length} takes` : 'take'}</button>
      ${cont}<span class="muted">${lengths}</span></div>
    <div class="takes">${c.takes.map((t) => takeCard(t, models)).join('')}</div>`;
}

export async function render(el, id) {
  const [models, data] = await Promise.all([api('/api/video-models'), api(`/api/episodes/${id}`)]);
  const elements = await api(`/api/series/${data.series.id}/elements`);
  const picks = loadPicks().filter((p) => models.some((m) => m.id === p.model));
  const { episode, series } = data;
  crumbs([series.title, `#/series/${series.id}`], [`E${pad(episode.number)} ${episode.title}`]);
  el.innerHTML = `<h1>E${pad(episode.number)} · ${esc(episode.title)}</h1><div class="toolbar" id="tb"></div><div id="clips"></div>`;

  const sigs = new Map();
  let clips = data.clips;
  const draw = () => {
    el.querySelector('#tb').innerHTML = toolbar(models, picks);
    const root = el.querySelector('#clips');
    for (const c of clips) {
      let sec = root.querySelector(`[data-clip="${c.id}"]`);
      if (!sec) {
        sec = Object.assign(document.createElement('section'), { className: 'clip' });
        sec.dataset.clip = c.id;
        root.append(sec);
      }
      sec._clip = c;
      // Only redraw a clip when something visible changed, so playing videos aren't reset.
      const sig = JSON.stringify([c.title, c.element_ids, c.takes.map((t) => [t.id, t.status, t.kept]), picks]);
      if (sigs.get(c.id) === sig) continue;
      sigs.set(c.id, sig);
      const open = sec.querySelector('details')?.open;
      sec.innerHTML = clipSection(c, elements, models, picks);
      if (open) sec.querySelector('details').open = true;
    }
  };
  const refresh = async () => { clips = (await api(`/api/episodes/${id}`)).clips; draw(); };
  draw();

  el.querySelector('#tb').onchange = (e) => {
    const i = Number(e.target.closest('[data-i]').dataset.i);
    if (e.target.classList.contains('pm')) {
      const m = models.find((x) => x.id === e.target.value);
      if (!m) picks.splice(i, 1);
      else picks[i] = { model: m.id, ...(m.resolutions ? { resolution: m.resolutions.includes('720p') ? '720p' : m.resolutions[0] } : {}) };
    } else {
      picks[i].resolution = e.target.value;
    }
    savePicks(picks);
    draw();
  };

  el.querySelector('#clips').onclick = async (e) => {
    const sec = e.target.closest('.clip');
    const btn = e.target.closest('button');
    if (!sec || !btn) return;
    const c = sec._clip;
    if (btn.classList.contains('chip')) {
      const eid = Number(btn.dataset.el);
      const ids = c.element_ids.includes(eid) ? c.element_ids.filter((x) => x !== eid) : [...c.element_ids, eid];
      await busy(btn, () => api(`/api/clips/${c.id}`, { element_ids: ids }));
    } else if (btn.classList.contains('gen')) {
      await busy(btn, () => api(`/api/clips/${c.id}/takes`, { picks, continue_from_previous: !!sec.querySelector('.cont')?.checked }));
    } else if (btn.dataset.act === 'retry') {
      await busy(btn, () => api(`/api/takes/${btn.dataset.take}/retry`, {}));
    } else if (btn.dataset.act) {
      const on = btn.classList.contains(btn.dataset.act === 'keep' ? 'on' : 'off');
      await busy(btn, () => api(`/api/takes/${btn.dataset.take}/kept`, { kept: on ? null : btn.dataset.act === 'keep' }));
    }
    refresh();
  };

  el.querySelector('#clips').onchange = (e) => {
    const c = e.target.closest('.clip')?._clip;
    if (!c) return;
    if (e.target.classList.contains('prompt')) api(`/api/clips/${c.id}`, { prompt: e.target.value }).then(refresh);
    if (e.target.classList.contains('title')) api(`/api/clips/${c.id}`, { title: e.target.value }).then(refresh);
  };

  // Poll only while something is rendering.
  const active = () => clips.some((c) => c.takes.some((t) => ['pending', 'submitting', 'in_progress'].includes(t.status)));
  const timer = setInterval(() => { if (active()) refresh(); }, 10000);
  return () => clearInterval(timer);
}
