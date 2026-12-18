import { api, busy, crumbs, esc, media, money, readFileAsDataUrl, toast } from '/app.js';

const KINDS = [['character', 'Characters'], ['location', 'Locations'], ['prop', 'Props']];
// Starting point for the image prompt; the description from the script does the heavy lifting.
const SUFFIX = {
  character: 'Character reference: full-body and close-up of the same person, plain neutral background, photorealistic, soft cinematic light. No text, captions or labels.',
  location: 'Establishing shot of the location, no people, photorealistic, cinematic light. No text or signage.',
  prop: 'Product-style reference of the object, plain background, photorealistic. No text or labels.',
};
const DEFAULT_IMAGE_MODEL = 'google/gemini-nano-banana-3';

const imageModelOptions = (models, pick) =>
  models.map((m) => `<option value="${esc(m.id)}" ${m.id === pick ? 'selected' : ''}>${esc(m.id)}</option>`).join('');

function card(e, models, aspect) {
  const lastModel = localStorage.getItem('imageModel') ?? DEFAULT_IMAGE_MODEL;
  const spent = e.images.reduce((s, i) => s + (i.cost ?? 0), 0);
  return `<div class="panel" data-id="${e.id}">
    <div class="row" style="justify-content:space-between">
      <input class="name" value="${esc(e.name)}" style="font-weight:600;flex:1">
      <button class="ghost del" title="Delete">Delete</button>
    </div>
    <textarea class="desc" placeholder="Description (from the script's cast list or your own)" style="margin-top:8px;min-height:64px">${esc(e.description)}</textarea>
    <div class="thumbs" style="margin:8px 0">${e.images.map((i) => `
      <div class="thumb ${i.is_primary ? 'primary' : ''}" data-img="${i.id}" title="${esc(i.model ?? 'uploaded')}${i.is_primary ? ' · primary' : ' · click to make primary'}">
        <img src="${media(i.path)}"><span class="x">×</span></div>`).join('') || '<span class="muted">No images yet.</span>'}
    </div>
    ${spent ? `<div class="muted">Images: ${money(spent)}</div>` : ''}
    <details style="margin-top:8px"><summary class="muted">Generate images</summary>
      <textarea class="prompt" style="margin-top:6px">${esc(`${e.description}\n\n${SUFFIX[e.kind]}`.trim())}</textarea>
      <div class="row" style="margin-top:6px">
        <select class="model" style="max-width:240px">${imageModelOptions(models, lastModel)}</select>
        <select class="aspect">${['3:4', '9:16', '1:1', '16:9'].map((a) => `<option ${a === (e.kind === 'location' ? aspect : '3:4') ? 'selected' : ''}>${a}</option>`).join('')}</select>
        <select class="n">${[1, 2, 4].map((n) => `<option value="${n}">×${n}</option>`).join('')}</select>
        <label class="muted"><input type="checkbox" class="use-existing" ${e.images.length ? '' : 'disabled'}> match existing</label>
        <button class="gen">Generate</button>
      </div>
    </details>
    <div class="row" style="margin-top:8px">
      <label class="ghost" style="cursor:pointer"><input type="file" class="upload" accept="image/png,image/jpeg,image/webp" multiple hidden><span class="muted">Upload image…</span></label>
    </div>
    ${e.kind === 'character' ? `<details style="margin-top:8px" ${e.voice_url ? 'open' : ''}><summary class="muted">Voice sample (optional)</summary>
      <input class="voice" placeholder="https://… public link to an audio clip" value="${esc(e.voice_url ?? '')}" style="width:100%;margin-top:6px">
      <div class="muted">Sent to models that take audio references (HappyWan). Must be a public https link.</div></details>` : ''}
  </div>`;
}

export async function render(el, id) {
  const [{ series }, elements, models] = await Promise.all([
    api(`/api/series/${id}`), api(`/api/series/${id}/elements`), api('/api/image-models'),
  ]);
  crumbs([series.title, `#/series/${id}`], ['Library']);
  el.innerHTML = `
    <h1>${esc(series.title)}</h1>
    <div class="tabs"><a href="#/series/${id}">Episodes</a><a class="active" href="#/series/${id}/library">Library</a></div>
    ${KINDS.map(([kind, label]) => `
      <h2>${label}</h2>
      <div class="grid">${elements.filter((e) => e.kind === kind).map((e) => card(e, models, series.aspect_ratio)).join('')}</div>
      <form class="row add" data-kind="${kind}" style="margin-top:10px">
        <input name="name" placeholder="New ${kind} name" required><button class="ghost">Add</button>
      </form>`).join('')}`;

  const reload = () => render(el, id);
  const alertErr = (err) => toast(err.message);
  const save = (eid, body) => api(`/api/elements/${eid}`, body).catch(alertErr);

  el.querySelectorAll('form.add').forEach((f) => (f.onsubmit = (e) => {
    e.preventDefault();
    busy(f.querySelector('button'), async () => { await api(`/api/series/${id}/elements`, { kind: f.dataset.kind, name: f.name.value }); reload(); });
  }));

  el.querySelectorAll('[data-id]').forEach((c) => {
    const eid = c.dataset.id;
    c.querySelector('.name').onchange = (e) => save(eid, { name: e.target.value, voice_url: c.querySelector('.voice')?.value });
    c.querySelector('.desc').onchange = (e) => save(eid, { description: e.target.value, voice_url: c.querySelector('.voice')?.value });
    const voice = c.querySelector('.voice');
    if (voice) voice.onchange = () => save(eid, { voice_url: voice.value });
    c.querySelector('.del').onclick = (e) => confirm('Delete this and its images?') && busy(e.target, async () => { await api(`/api/elements/${eid}`, undefined, 'DELETE'); reload(); });
    c.querySelector('.upload').onchange = async (e) => {
      for (const file of e.target.files) await api(`/api/elements/${eid}/images`, { dataUrl: await readFileAsDataUrl(file) }).catch(alertErr);
      reload();
    };
    c.querySelector('.gen').onclick = (e) => busy(e.target, async () => {
      const model = c.querySelector('.model').value;
      localStorage.setItem('imageModel', model);
      e.target.textContent = 'Generating…';
      await api(`/api/elements/${eid}/generate`, {
        model, prompt: c.querySelector('.prompt').value, aspect_ratio: c.querySelector('.aspect').value,
        n: c.querySelector('.n').value, use_existing: c.querySelector('.use-existing').checked,
      });
      reload();
    }).finally(() => (e.target.textContent = 'Generate'));
    c.querySelectorAll('.thumb').forEach((t) => {
      t.querySelector('img').onclick = async () => { await api(`/api/element-images/${t.dataset.img}/primary`, {}); reload(); };
      t.querySelector('.x').onclick = async () => { if (confirm('Delete image?')) { await api(`/api/element-images/${t.dataset.img}`, undefined, 'DELETE'); reload(); } };
    });
  });
}
