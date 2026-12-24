// Web window: shows names, values and states; all work goes through /api → chief.
import { takeKey } from './key.js';
import { fieldValue, moreSettings } from './more_settings.js';

const KEY = takeKey({ location: window.location, history: window.history, storage: window.sessionStorage });

const state = {
  strings: {},
  lang: 'en',
  view: 'talk',
  jobs: [],
  notes: [],
  noteAfter: 0,
  providers: { model: [], search: [] },
  settings: {},
  cards: [],
  cardDetail: null,
  pendingConfirm: null,
  jobTimer: null,
  noteTimer: null,
  cardTimer: null,
};

function t(key) {
  return state.strings[key] || key;
}

function el(tag, props = {}, kids = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'className') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of kids) node.append(c);
  return node;
}

// Opened without the key (typed address, old bookmark): say how to open it, nothing else.
function showLocked(text) {
  if (document.body.dataset.locked) return;
  document.body.dataset.locked = '1';
  const p = document.createElement('p');
  p.className = 'locked';
  p.textContent = text;
  document.body.replaceChildren(p);
}

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, headers: { 'x-release6-token': KEY } };
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(path, opts);
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (r.status === 401 && data && data.locked) showLocked(data.error);
  if (!r.ok) throw Object.assign(new Error((data && data.error) || r.statusText), { status: r.status, data });
  return data;
}

function applyUiStrings() {
  document.documentElement.lang = state.lang;
  for (const node of document.querySelectorAll('[data-ui]')) {
    const s = state.strings[node.dataset.ui];
    if (s) node.textContent = s;
  }
  const q = document.getElementById('q');
  if (q) q.placeholder = t('window.ui.placeholder');
  document.title = state.strings['app.title'] || document.title;
}

async function loadUi() {
  const ui = await api('/api/ui');
  state.lang = ui.lang;
  state.strings = ui.strings;
  applyUiStrings();
}

function showView(name) {
  state.view = name;
  document.getElementById('view-talk').hidden = name !== 'talk';
  document.getElementById('view-changes').hidden = name !== 'changes';
  document.getElementById('view-settings').hidden = name !== 'settings';
  document.getElementById('nav-talk').setAttribute('aria-pressed', String(name === 'talk'));
  document.getElementById('nav-changes').setAttribute('aria-pressed', String(name === 'changes'));
  document.getElementById('nav-settings').setAttribute('aria-pressed', String(name === 'settings'));
  if (name === 'changes') {
    state.cardDetail = null;
    state.pendingConfirm = null;
    refreshCards().catch(showError);
  } else {
    stopCardPoll();
  }
}

function statusWord(status) {
  return t(`window.ui.status_${status}`);
}

function originWord(origin) {
  return t(`window.ui.origin_${origin}`);
}

function fieldBlock(nameKey, value) {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('div', { className: 'field-name', text: t(nameKey) }));
  wrap.append(el('div', { className: 'field-value', text: value == null ? '' : String(value) }));
  return wrap;
}

function renderCardRow(card) {
  const li = el('li', {
    className: 'card-row',
    'data-id': card.id,
    onClick: () => openCard(card.id).catch(showError),
  });
  const head = el('div', { className: 'card-head' });
  head.append(el('div', { className: 'job-text', text: card.title || '' }));
  head.append(el('div', { className: 'status', text: statusWord(card.status) }));
  li.append(head);
  const meta = el('div', { className: 'card-meta' });
  meta.append(el('span', { text: originWord(card.origin) }));
  meta.append(el('span', { text: `${t('window.ui.created')}: ${card.createdAt || ''}` }));
  li.append(meta);
  return li;
}

function renderCardList() {
  const root = document.getElementById('repair-cards');
  const detail = document.getElementById('repair-detail');
  root.hidden = false;
  detail.hidden = true;
  detail.replaceChildren();
  root.replaceChildren();
  for (const card of state.cards) root.append(renderCardRow(card));
}

function renderChecks(checks) {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('div', { className: 'field-name', text: t('window.ui.checks') }));
  for (const c of checks || []) {
    const row = el('div', { className: 'check-row' });
    const pass = c.ok ? t('window.ui.passed') : t('window.ui.not_passed');
    row.append(el('span', { text: `${c.name}: ${pass}` }));
    if (c.detail) row.append(el('div', { className: 'field-value', text: String(c.detail) }));
    wrap.append(row);
  }
  return wrap;
}

function renderFiles(files) {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('div', { className: 'field-name', text: t('window.ui.files') }));
  for (const f of files || []) wrap.append(el('div', { className: 'file-row', text: f }));
  return wrap;
}

function renderPatch(card) {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('div', { className: 'field-name', text: t('window.ui.patch') }));
  if (card.patchCut) wrap.append(el('div', { className: 'marker', text: t('window.ui.patch_cut') }));
  const pre = el('pre', { className: 'repair-patch' });
  pre.textContent = card.patch == null ? '' : String(card.patch);
  wrap.append(pre);
  return wrap;
}

function renderSetting(card) {
  const wrap = el('div', { className: 'field' });
  wrap.append(el('div', { className: 'field-name', text: t('window.ui.setting') }));
  const s = card.setting || {};
  wrap.append(el('div', { className: 'field-value', text: `${s.key == null ? '' : String(s.key)} = ${s.value == null ? '' : String(s.value)}` }));
  wrap.append(
    el('button', {
      type: 'button',
      text: t('window.ui.apply_setting'),
      onClick: () => applySuggestedSetting(card).catch(showError),
    }),
  );
  return wrap;
}

function renderCardActions(card) {
  const row = el('div', { className: 'repair-actions' });
  if (card.status === 'waiting') {
    row.append(
      el('button', { type: 'button', text: t('window.ui.start_draft'), onClick: () => cardAction(card, 'start').catch(showError) }),
      el('button', { type: 'button', text: t('window.ui.discard'), onClick: () => rejectCard(card).catch(showError) }),
    );
  } else if (card.status === 'drafting') {
    row.append(el('button', { type: 'button', text: t('window.ui.stop_draft'), onClick: () => cardAction(card, 'stop').catch(showError) }));
  } else if (card.status === 'ready') {
    if (state.pendingConfirm === 'approve') {
      row.append(
        el('button', {
          type: 'button',
          text: t('window.ui.confirm'),
          onClick: () => approveCard(card).catch(showError),
        }),
      );
    } else {
      row.append(
        el('button', {
          type: 'button',
          text: t('window.ui.approve'),
          onClick: () => {
            state.pendingConfirm = 'approve';
            renderCardDetail(card);
          },
        }),
      );
    }
    row.append(
      el('button', {
        type: 'button',
        text: t('window.ui.reject'),
        onClick: () => rejectCard(card).catch(showError),
      }),
    );
  } else if (card.status === 'refused') {
    row.append(
      el('button', {
        type: 'button',
        text: t('window.ui.reject'),
        onClick: () => rejectCard(card).catch(showError),
      }),
    );
  } else if (card.status === 'applied') {
    if (state.pendingConfirm === 'revert') {
      row.append(
        el('button', {
          type: 'button',
          text: t('window.ui.confirm'),
          onClick: () => revertCard(card).catch(showError),
        }),
      );
    } else {
      row.append(
        el('button', {
          type: 'button',
          text: t('window.ui.revert'),
          onClick: () => {
            state.pendingConfirm = 'revert';
            renderCardDetail(card);
          },
        }),
      );
    }
  }
  return row;
}

function renderCardDetail(card) {
  state.cardDetail = card;
  const root = document.getElementById('repair-cards');
  const detail = document.getElementById('repair-detail');
  root.hidden = true;
  detail.hidden = false;
  detail.replaceChildren();
  detail.append(el('div', { className: 'job-text', text: card.title || '' }));
  detail.append(el('div', { className: 'status', text: statusWord(card.status) }));
  detail.append(el('div', { className: 'card-meta' }, [
    el('span', { text: originWord(card.origin) }),
    el('span', { text: `${t('window.ui.created')}: ${card.createdAt || ''}` }),
  ]));
  detail.append(fieldBlock('window.ui.request', card.request));
  detail.append(fieldBlock('window.ui.diagnosis', card.diagnosis));
  detail.append(fieldBlock('window.ui.summary', card.summary));
  if (card.status === 'setting' && card.setting) detail.append(renderSetting(card));
  // How the change is checked once it is in, and what that check saw (effect.js).
  if (card.visible) {
    const v = card.visible;
    detail.append(fieldBlock('window.ui.effect_check', v.none ? `${t('window.ui.effect_none')}: ${v.none}` : `「${v.request}」 · ${v.check} · ${v.value}`));
  }
  if (card.effect) {
    const word = card.effect.ok === true ? 'window.ui.effect_seen' : card.effect.ok === false ? 'window.ui.effect_not_seen' : 'window.ui.effect_unmeasured';
    detail.append(fieldBlock('window.ui.effect_result', `${t(word)} · ${card.effect.seen}`));
  }
  if (card.files && card.files.length) detail.append(renderFiles(card.files));
  if (card.gate && card.gate.checks) detail.append(renderChecks(card.gate.checks));
  if (card.patch != null) detail.append(renderPatch(card));
  if (card.error) detail.append(fieldBlock('window.ui.error', card.error));
  if (card.commit) detail.append(fieldBlock('window.ui.commit', card.commit));
  detail.append(renderCardActions(card));
}

function renderChanges() {
  if (state.cardDetail) renderCardDetail(state.cardDetail);
  else renderCardList();
}

function stopCardPoll() {
  if (state.cardTimer) {
    clearInterval(state.cardTimer);
    state.cardTimer = null;
  }
}

function scheduleCardPoll() {
  stopCardPoll();
  const busy = state.cards.some((c) => c.status === 'drafting' || c.status === 'gating');
  if (!busy || state.view !== 'changes') return;
  state.cardTimer = setInterval(() => {
    refreshCards().catch(() => {});
  }, 5000);
}

async function refreshCards() {
  const data = await api('/api/repair/cards');
  state.cards = data.cards || [];
  if (state.cardDetail) {
    const fresh = state.cards.find((c) => c.id === state.cardDetail.id);
    if (fresh) state.cardDetail = fresh;
  }
  renderChanges();
  scheduleCardPoll();
}

async function openCard(id) {
  const card = await api(`/api/repair/cards/${encodeURIComponent(id)}`);
  state.pendingConfirm = null;
  renderCardDetail(card);
}

async function applySuggestedSetting(card) {
  const key = card.setting && card.setting.key;
  if (!key) return;
  await putSetting(key, card.setting.value);
  await loadSettings();
}

function showRestarting() {
  const old = document.getElementById('repair-restarting');
  if (old) old.remove();
  document.body.prepend(el('p', { id: 'repair-restarting', className: 'restarting', role: 'status', text: t('window.ui.restarting') }));
}

async function waitForRestart() {
  showRestarting();
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      await api('/api/health');
      location.reload();
      return;
    } catch {
      /* still down */
    }
  }
}

async function approveCard(card) {
  const hash = card.gate && card.gate.hash;
  const res = await api(`/api/repair/cards/${encodeURIComponent(card.id)}/approve`, { method: 'POST', body: { hash } });
  state.pendingConfirm = null;
  if (res && res.restart) {
    await waitForRestart();
    return;
  }
  await refreshCards();
}

async function cardAction(card, action) {
  await api(`/api/repair/cards/${encodeURIComponent(card.id)}/${action}`, { method: 'POST', body: {} });
  await refreshCards();
}

async function rejectCard(card) {
  await api(`/api/repair/cards/${encodeURIComponent(card.id)}/reject`, { method: 'POST', body: {} });
  state.pendingConfirm = null;
  state.cardDetail = null;
  await refreshCards();
}

async function revertCard(card) {
  const res = await api(`/api/repair/cards/${encodeURIComponent(card.id)}/revert`, { method: 'POST', body: {} });
  state.pendingConfirm = null;
  if (res && res.restart) {
    await waitForRestart();
    return;
  }
  await refreshCards();
}

function renderEvidence(list) {
  if (!list || !list.length) return null;
  const wrap = el('div', { className: 'evidence' });
  wrap.append(el('div', { text: t('window.ui.evidence') }));
  for (const e of list) {
    const line = el('div');
    if (e.kind === 'web' && /^https?:\/\//i.test(e.ref)) {
      const a = el('a', { href: e.ref, target: '_blank', rel: 'noopener noreferrer' });
      a.textContent = e.title || e.ref;
      line.append(a);
    } else {
      line.append(el('span', { text: e.title || e.ref }));
    }
    wrap.append(line);
  }
  return wrap;
}

function renderQuestion(job) {
  if (!job.question) return null;
  const wrap = el('div', { className: 'question' });
  wrap.append(el('div', { text: job.question.text }));
  const choices = job.question.choices || [];
  if (choices.length) {
    const row = el('div', { className: 'choices' });
    for (const c of choices) {
      row.append(
        el('button', {
          type: 'button',
          text: c.text,
          onClick: () => answerJob(job.id, c.value),
        }),
      );
    }
    wrap.append(row);
  } else {
    const form = el('form');
    const input = el('input', { autocomplete: 'off' });
    form.append(input);
    form.append(el('button', { type: 'submit', text: t('window.ui.send') }));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      answerJob(job.id, input.value);
    });
    wrap.append(form);
  }
  return wrap;
}

function renderJob(job) {
  const li = el('li', { className: 'job', 'data-id': job.id });
  const head = el('div', { className: 'job-head' });
  head.append(el('div', { className: 'job-text', text: job.text }));
  head.append(el('div', { className: 'status', text: statusWord(job.status) }));
  li.append(head);
  const minutes = renderMinutes(job);
  if (minutes) li.append(minutes);
  if (job.answer) {
    const ans = el('div', { className: 'answer' });
    ans.append(renderRich(job.answer.text));
    if (job.answer.needsTranslation) {
      ans.append(el('span', { className: 'marker', text: t('window.ui.needs_translation') }));
    }
    li.append(ans);
  }
  for (const n of job.notices || []) li.append(el('div', { className: 'notice', text: n }));
  if (job.error) li.append(el('div', { className: 'error', text: job.error.text }));
  const q = renderQuestion(job);
  if (q) li.append(q);
  const ev = renderEvidence(job.evidence);
  if (ev) li.append(ev);
  return li;
}

function renderJobs() {
  const root = document.getElementById('jobs');
  root.replaceChildren();
  for (const job of state.jobs) root.append(renderJob(job));
}

function renderNotes() {
  const root = document.getElementById('notes');
  root.replaceChildren();
  const newestFirst = [...state.notes].sort((a, b) => b.id - a.id);
  for (const n of newestFirst) {
    const li = el('li', { className: 'note' });
    li.append(el('div', { text: n.text }));
    root.append(li);
  }
}

async function refreshJobs() {
  const data = await api('/api/requests');
  state.jobs = data.jobs || [];
  feedTable(state.jobs);
  renderJobs();
  scheduleJobPoll();
}

function scheduleJobPoll() {
  if (state.jobTimer) {
    clearInterval(state.jobTimer);
    state.jobTimer = null;
  }
  const open = state.jobs.some((j) => j.status === 'queued' || j.status === 'running');
  if (open) {
    state.jobTimer = setInterval(() => {
      refreshJobs().catch(() => {});
    }, 1000);
  }
}

async function answerJob(id, value) {
  await api(`/api/requests/${encodeURIComponent(id)}/answer`, { method: 'POST', body: { value } });
  await refreshJobs();
}

async function submitRequest(text) {
  await api('/api/requests', { method: 'POST', body: { text } });
  await refreshJobs();
}

async function refreshNotes() {
  const data = await api(`/api/notifications?after=${state.noteAfter}`);
  const notes = data.notes || [];
  if (!notes.length) return;
  for (const n of notes) {
    state.notes.push(n);
    if (n.id > state.noteAfter) state.noteAfter = n.id;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(n.text);
      } catch {
        /* ignore */
      }
    }
  }
  renderNotes();
}

function fillSelect(select, providers, value) {
  select.replaceChildren();
  select.append(el('option', { value: '', text: t('window.ui.choose') }));
  for (const p of providers) {
    if (p.name === 'fake' && value !== 'fake') continue; // the tests' stand-in is not a choice for a person
    const opt = el('option', { value: p.name, text: p.label });
    select.append(opt);
  }
  select.value = value || '';
}

function settingValue(key) {
  const row = state.settings[key];
  return row ? row.value : '';
}

function keyStateLabel(set) {
  return set ? t('window.ui.key_set') : t('window.ui.key_not_set');
}

async function loadSettings() {
  const [settingsRes, providers] = await Promise.all([api('/api/settings'), api('/api/providers')]);
  state.providers = providers;
  state.settings = Object.fromEntries((settingsRes.settings || []).map((s) => [s.key, s]));

  document.getElementById('set-language').value = settingValue('core.language') || 'en';
  fillSelect(document.getElementById('set-model-provider'), providers.model, settingValue('core.model.provider'));
  document.getElementById('set-model-name').value = settingValue('core.model.name') || '';
  document.getElementById('set-model-base').value = settingValue('core.model.base_url') || '';
  document.getElementById('model-key-state').textContent = keyStateLabel(
    (providers.model.find((p) => p.name === settingValue('core.model.provider')) || {}).keySet,
  );
  document.getElementById('set-model-key').value = '';

  fillSelect(document.getElementById('set-fallback-provider'), providers.model, settingValue('core.model.fallback.provider'));
  document.getElementById('set-fallback-name').value = settingValue('core.model.fallback.name') || '';
  document.getElementById('set-fallback-base').value = settingValue('core.model.fallback.base_url') || '';
  document.getElementById('fallback-key-state').textContent = keyStateLabel(
    (providers.model.find((p) => p.name === settingValue('core.model.fallback.provider')) || {}).keySet,
  );
  document.getElementById('set-fallback-key').value = '';

  fillSelect(document.getElementById('set-search-provider'), providers.search, settingValue('core.search.provider'));
  document.getElementById('set-search-base').value = settingValue('core.search.base_url') || '';
  document.getElementById('search-key-state').textContent = keyStateLabel(
    (providers.search.find((p) => p.name === settingValue('core.search.provider')) || {}).keySet,
  );
  document.getElementById('set-search-key').value = '';

  document.getElementById('set-brief').checked = !!settingValue('secretary.morning_brief');
  document.getElementById('set-brief-time').value = settingValue('secretary.morning_brief_time') || '';
  document.getElementById('set-push-telegram').checked = !!settingValue('core.push.telegram');
  document.getElementById('set-telegram-chat').value = settingValue('core.push.telegram_chat_id') || '';
  document.getElementById('telegram-key-state').textContent = keyStateLabel(providers.push && providers.push.telegram.keySet);
  document.getElementById('set-telegram-key').value = '';

  document.getElementById('set-budget-daily').value = settingValue('core.budget.daily_tokens');
  document.getElementById('set-budget-background').value = settingValue('core.budget.background_daily_tokens');
  renderMoreSettings(settingsRes.settings || []);
}

function renderMoreSettings(rows) {
  const form = document.getElementById('settings-form');
  const box = document.getElementById('more-settings');
  box.replaceChildren();
  const onPage = [...form.elements].map((e) => e.name).filter(Boolean);
  for (const row of moreSettings(rows, onPage)) {
    let field;
    if (row.type === 'boolean') {
      field = el('input', { type: 'checkbox' });
      field.checked = row.value === true;
    } else if (row.enum) {
      field = el('select', {}, row.enum.map((v) => el('option', { value: v, text: v })));
      field.value = row.value;
    } else {
      field = el('input', row.type === 'integer' ? { type: 'number', step: '1', min: row.min, max: row.max } : { autocomplete: 'off' });
      field.value = row.value === null || row.value === undefined ? '' : row.value;
    }
    field.dataset.key = row.key;
    field.addEventListener('change', async () => {
      const value = fieldValue(row, field);
      if (value !== undefined) await putSetting(row.key, value);
      await loadSettings();
    });
    const name = el('span', { text: row.label });
    box.append(el('label', row.type === 'boolean' ? { className: 'check' } : {}, row.type === 'boolean' ? [field, name] : [name, field]));
  }
}

async function putSetting(key, value) {
  await api(`/api/settings/${encodeURIComponent(key)}`, { method: 'PUT', body: { value } });
}

async function putSecret(name, value) {
  if (!name) return;
  await api(`/api/secrets/${encodeURIComponent(name)}`, { method: 'PUT', body: { value } });
}

function wireSettings() {
  document.getElementById('set-language').addEventListener('change', async (e) => {
    await putSetting('core.language', e.target.value);
    await loadUi();
    await loadSettings();
    renderJobs();
    renderNotes();
    if (state.view === 'changes') renderChanges();
  });

  const bindText = (id, key, parse = (v) => v) => {
    const node = document.getElementById(id);
    const save = async () => {
      await putSetting(key, parse(node.value));
      await loadSettings();
    };
    node.addEventListener('change', save);
  };

  // The main model and the stand-in are chosen the same way: a provider fills its defaults.
  const bindModelPath = (idPrefix, keyPrefix) => {
    document.getElementById(`set-${idPrefix}-provider`).addEventListener('change', async (e) => {
      const name = e.target.value;
      await putSetting(`${keyPrefix}.provider`, name);
      const p = state.providers.model.find((x) => x.name === name);
      if (p) {
        if (p.defaultModel) {
          document.getElementById(`set-${idPrefix}-name`).value = p.defaultModel;
          await putSetting(`${keyPrefix}.name`, p.defaultModel);
        }
        if (p.defaultBaseUrl) {
          document.getElementById(`set-${idPrefix}-base`).value = p.defaultBaseUrl;
          await putSetting(`${keyPrefix}.base_url`, p.defaultBaseUrl);
        }
      }
      await loadSettings();
    });
    bindText(`set-${idPrefix}-name`, `${keyPrefix}.name`);
    bindText(`set-${idPrefix}-base`, `${keyPrefix}.base_url`);
    document.getElementById(`set-${idPrefix}-key`).addEventListener('change', async (e) => {
      await putSecret(document.getElementById(`set-${idPrefix}-provider`).value, e.target.value);
      e.target.value = '';
      await loadSettings();
    });
  };
  bindModelPath('model', 'core.model');
  bindModelPath('fallback', 'core.model.fallback');
  bindText('set-search-base', 'core.search.base_url');
  bindText('set-budget-daily', 'core.budget.daily_tokens', (v) => Number(v));
  bindText('set-budget-background', 'core.budget.background_daily_tokens', (v) => Number(v));

  document.getElementById('set-search-provider').addEventListener('change', async (e) => {
    const name = e.target.value;
    await putSetting('core.search.provider', name);
    const p = state.providers.search.find((x) => x.name === name);
    if (p && p.defaultBaseUrl) {
      document.getElementById('set-search-base').value = p.defaultBaseUrl;
      await putSetting('core.search.base_url', p.defaultBaseUrl);
    }
    await loadSettings();
  });

  const bindCheck = (id, key) => {
    document.getElementById(id).addEventListener('change', async (e) => {
      await putSetting(key, e.target.checked);
      await loadSettings();
    });
  };
  bindCheck('set-brief', 'secretary.morning_brief');
  bindText('set-brief-time', 'secretary.morning_brief_time');
  bindCheck('set-push-telegram', 'core.push.telegram');
  bindText('set-telegram-chat', 'core.push.telegram_chat_id', (v) => v.trim());
  document.getElementById('set-telegram-key').addEventListener('change', async (e) => {
    await putSecret('telegram', e.target.value.trim());
    e.target.value = '';
    await loadSettings();
  });
  document.getElementById('push-test').addEventListener('click', async () => {
    const out = document.getElementById('push-test-result');
    out.textContent = '…';
    const r = await api('/api/push/test', { method: 'POST', body: {} });
    out.textContent = r.sent ? t('window.ui.push_sent') : `${t('window.ui.push_not_sent')}: ${r.say || r.reason}`;
  });

  document.getElementById('set-search-key').addEventListener('change', async (e) => {
    const provider = document.getElementById('set-search-provider').value;
    await putSecret(provider, e.target.value);
    e.target.value = '';
    await loadSettings();
  });
}

function wireTalk() {
  document.getElementById('ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('q');
    const text = input.value;
    input.value = '';
    await submitRequest(text);
  });

  document.getElementById('new-chat').addEventListener('click', async () => {
    await api('/api/conversation/new', { method: 'POST', body: {} });
    document.getElementById('q').focus();
  });

  document.getElementById('notify-enable').addEventListener('click', async () => {
    if (typeof Notification === 'undefined') return;
    await Notification.requestPermission();
  });
}

function wireNav() {
  document.getElementById('nav-talk').addEventListener('click', () => showView('talk'));
  document.getElementById('nav-changes').addEventListener('click', () => showView('changes'));
  document.getElementById('nav-settings').addEventListener('click', () => showView('settings'));
}

// ---- Answers: the little markdown models use (bold, code, lists, headings), built as DOM nodes —
// never as HTML, so nothing in an answer can become markup.
function inlineRich(text) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    out.push(m[1] !== undefined ? el('strong', { text: m[1] }) : el('code', { text: m[2] }));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

function renderRich(text) {
  const root = el('div', { className: 'rich' });
  let list = null;
  let para = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const number = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const head = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (bullet || number) {
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tagName.toLowerCase() !== tag) {
        list = el(tag);
        root.append(list);
      }
      list.append(el('li', {}, inlineRich((bullet || number)[1])));
      para = null;
      continue;
    }
    list = null;
    if (!line.trim()) {
      para = null;
      continue;
    }
    if (head) {
      root.append(el('p', { className: 'rich-head' }, inlineRich(head[1])));
      para = null;
      continue;
    }
    if (para) para.append(el('br'));
    else {
      para = el('p');
      root.append(para);
    }
    para.append(...inlineRich(line));
  }
  return root;
}

// ---- The round table: the chief and every running module, and what each is doing now. ----
// Drawn from each request's minutes (job.trace), played back in order, so a step that took a
// millisecond between two polls is still seen. A module the system builds for itself gets a seat.
const SVG_NS = 'http://www.w3.org/2000/svg';
const TABLE = { cx: 180, cy: 120, board: 56, ring: 88, seat: 9 };
const PLAY_MS = 450;
const HOLD_MS = 2500;

state.table = { seats: [], busy: [], seen: new Map(), queue: [], phase: 'idle', who: '', cap: '', lit: new Map(), lastAt: 0, drawn: '', first: true };
state.minutesOpen = new Map();

function fmt(key, params = {}) {
  return t(key).replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
}

function seatName(who) {
  const s = String(who || '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function svg(tag, attrs = {}, text) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

function seatPlaces() {
  const names = ['chief', ...state.table.seats.map((s) => s.name)];
  return names.map((name, i) => {
    const a = ((-90 + (360 / names.length) * i) * Math.PI) / 180;
    return { name, a, x: TABLE.cx + TABLE.ring * Math.cos(a), y: TABLE.cy + TABLE.ring * Math.sin(a) };
  });
}

function drawTable() {
  const tb = state.table;
  const root = document.getElementById('table-svg');
  if (!root) return;
  const sig = JSON.stringify([tb.seats.map((s) => s.name), tb.phase, tb.who, tb.cap, [...tb.lit], state.lang]);
  if (sig === tb.drawn) return; // unchanged: keep the running animations as they are
  tb.drawn = sig;
  const places = seatPlaces();
  const chief = places[0];
  const kids = [svg('circle', { cx: TABLE.cx, cy: TABLE.cy, r: TABLE.board, class: `board board--${tb.phase}` })];
  for (const p of places.slice(1)) {
    const mode = tb.lit.get(p.name);
    if (mode === 'work' || mode === 'assigned') kids.push(svg('line', { x1: chief.x, y1: chief.y, x2: p.x, y2: p.y, class: `link link--${mode}` }));
  }
  kids.push(svg('text', { x: TABLE.cx, y: TABLE.cy + 4, 'text-anchor': 'middle', class: 'board-phase' }, t(`window.ui.phase_${tb.phase}`)));
  for (const p of places) {
    const mode = tb.lit.get(p.name) || 'idle';
    const g = svg('g', { class: `seat seat--${mode}` });
    if (mode === 'work') g.append(svg('circle', { cx: p.x, cy: p.y, r: TABLE.seat + 6, class: 'seat-spin' }));
    g.append(svg('circle', { cx: p.x, cy: p.y, r: TABLE.seat, class: 'seat-dot' }));
    const cos = Math.cos(p.a);
    const sin = Math.sin(p.a);
    const anchor = Math.abs(cos) < 0.35 ? 'middle' : cos > 0 ? 'start' : 'end';
    g.append(svg('text', { x: p.x + cos * (TABLE.seat + 8), y: p.y + sin * (TABLE.seat + 10) + 4, 'text-anchor': anchor, class: 'seat-label' }, seatName(p.name)));
    kids.push(g);
  }
  root.replaceChildren(...kids);
  const cap = document.getElementById('table-caption');
  if (cap) cap.textContent = tb.phase === 'idle' ? '' : [tb.who ? seatName(tb.who) : '', tb.cap].filter(Boolean).join(' · ');
}

function applyEvent(e) {
  const tb = state.table;
  tb.lastAt = Date.now();
  if (e.what === 'gather' || e.what === 'resume') {
    tb.lit = new Map([['chief', 'work']]);
    tb.phase = 'gather';
  } else if (e.what === 'brief') {
    tb.lit.set(e.who, 'brief');
  } else if (e.what === 'plan') {
    tb.phase = 'plan';
    tb.lit.set('chief', 'work');
  } else if (e.what === 'planned') {
    for (const [k, v] of tb.lit) if (v === 'brief') tb.lit.delete(k);
    for (const s of e.steps || []) tb.lit.set(s.who, 'assigned');
    tb.lit.set('chief', 'lead');
  } else if (e.what === 'step') {
    tb.phase = 'step';
    tb.lit.set('chief', 'lead');
    tb.lit.set(e.who, 'work');
  } else if (e.what === 'step_end') {
    tb.lit.set(e.who, ['done', 'partial'].includes(e.status) ? 'done' : e.status === 'needs_input' ? 'ask' : 'fail');
  } else if (e.what === 'ask') {
    tb.phase = 'ask';
  } else if (e.what === 'answer') {
    tb.phase = 'answer';
    tb.lit.set('chief', 'work');
  }
  tb.who = e.who;
  tb.cap = traceLine(e);
}

// Nothing to play and nothing running: a change being drafted, or rest.
function settleTable() {
  const tb = state.table;
  const busy = tb.busy[0];
  if (busy) {
    tb.phase = busy.what;
    tb.who = busy.who;
    tb.cap = busy.title;
    tb.lit = new Map([[busy.who, 'work']]);
  } else {
    tb.phase = 'idle';
    tb.who = '';
    tb.cap = '';
    tb.lit = new Map();
  }
}

function tableTick() {
  const tb = state.table;
  const n = tb.queue.length > 8 ? 3 : 1; // a long backlog plays faster, never skips
  for (let i = 0; i < n && tb.queue.length; i++) applyEvent(tb.queue.shift());
  if (!tb.queue.length) {
    const open = state.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!open && Date.now() - tb.lastAt > HOLD_MS) settleTable();
  }
  drawTable();
}

// New minutes go to the back of the queue, oldest request first. On the first look, finished
// requests are not replayed; a running one is played from its start.
function feedTable(jobs) {
  const tb = state.table;
  const ordered = [...jobs].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  for (const j of ordered) {
    const tr = j.trace || [];
    const live = j.status === 'queued' || j.status === 'running';
    const seen = tb.seen.has(j.id) ? tb.seen.get(j.id) : tb.first && !live ? tr.length : 0;
    for (const e of tr.slice(seen)) tb.queue.push(e);
    tb.seen.set(j.id, tr.length);
  }
  tb.first = false;
}

async function refreshTable() {
  const data = await api('/api/table');
  state.table.seats = data.seats || [];
  state.table.busy = data.busy || [];
  tableTick();
}

function traceLine(e) {
  if (e.what === 'brief') return fmt('window.ui.tr_brief', { n: e.chars });
  if (e.what === 'planned') {
    const steps = e.steps || [];
    if (!steps.length) return t('window.ui.tr_planned_none');
    return `${t('window.ui.tr_planned')}: ${steps.map((s) => `${seatName(s.who)} ${s.capability}`).join(' → ')}`;
  }
  if (e.what === 'step') return `${e.capability} · ${t('window.ui.tr_step')}`;
  if (e.what === 'step_end') return `${e.capability} · ${statusWord(e.status)}`;
  return t(`window.ui.tr_${e.what}`);
}

// Under each request: its minutes, open while it runs (or as the person left it).
function renderMinutes(job) {
  const tr = job.trace || [];
  if (!tr.length) return null;
  const live = job.status === 'queued' || job.status === 'running';
  const open = state.minutesOpen.has(job.id) ? state.minutesOpen.get(job.id) : live;
  const d = el('details', { className: 'minutes' });
  if (open) d.open = true;
  const summary = el('summary', { text: `${t('window.ui.minutes')} · ${tr.length}` });
  summary.addEventListener('click', () => state.minutesOpen.set(job.id, !d.open));
  d.append(summary);
  const ol = el('ol');
  const t0 = tr[0].at;
  for (const e of tr) {
    ol.append(
      el('li', {}, [
        el('span', { className: 'm-at', text: `+${((e.at - t0) / 1000).toFixed(1)}s` }),
        el('span', { className: 'm-who', text: seatName(e.who) }),
        el('span', { text: traceLine(e) }),
      ]),
    );
  }
  d.append(ol);
  return d;
}

async function boot() {
  await loadUi();
  await loadSettings();
  wireNav();
  wireTalk();
  wireSettings();

  if (!settingValue('core.model.provider')) showView('settings');
  else showView('talk');

  await refreshJobs();
  await refreshTable().catch(() => {});
  setInterval(tableTick, PLAY_MS);
  setInterval(() => {
    refreshTable().catch(() => {});
  }, 4000);
  await refreshNotes();
  state.noteTimer = setInterval(() => {
    refreshNotes().catch(() => {});
  }, 10000);
}

// One error line: a failed save or send shows here instead of vanishing.
function showError(err) {
  if (document.body.dataset.locked) return; // the locked page already says what to do
  const old = document.getElementById('error-line');
  if (old) old.remove();
  const line = el('p', { id: 'error-line', className: 'error', role: 'alert', text: `${t('window.ui.error')}: ${String((err && err.message) || err)}` });
  document.body.prepend(line);
}

window.addEventListener('unhandledrejection', (ev) => showError(ev.reason));

boot().catch(showError);
