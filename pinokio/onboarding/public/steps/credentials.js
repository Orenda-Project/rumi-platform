/**
 * credentials -- the fields that fill in `.env`: Brain's key and the optional
 * abilities, plus the field/save engine the Memory jack reuses.
 *
 * Everything shown here is read from the checkout's own catalogue, so the labels,
 * hints and "where to get it" links are the ones the terminal wizard uses. When
 * Rumi rewords a hint, this rewords with it.
 *
 * @module steps/credentials
 */

import { get, post } from '../api.js';
import { el, clear, mount, verdict, whereLink, slot, infoButton, infoToggle, serviceOf } from '../dom.js';

/** Which connection test belongs to which variable. */
const PROBE_FOR = {
  SUPABASE_URL: 'supabase',
  SUPABASE_SERVICE_ROLE_KEY: 'supabase',
  DATABASE_URL: 'database',
  OPENROUTER_API_KEY: 'openrouter',
  REDIS_URL: 'redis',
};

/** The group that has to be right before anything works. */
const REQUIRED_GROUP = 'core';

/**
 * Probe failures that arrive as network-speak.
 *
 * Everything else upstream reports is already written for a person -- these are
 * the ones that come straight from fetch, and "fetch failed" tells someone
 * setting Rumi up for the first time nothing at all.
 */
const OPAQUE = [
  [/^fetch failed$/i, 'Could not reach that address. Check it for typos, and check your internet connection.'],
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo/i, 'That address does not resolve. Check it for typos.'],
  [/ECONNREFUSED/i, 'Nothing is listening at that address.'],
  [/ETIMEDOUT|timeout/i, 'That address did not answer in time.'],
];

/** Keep upstream's wording wherever it is already meaningful. */
function humanise(detail, ok) {
  if (ok || !detail) return detail;
  const match = OPAQUE.find(([pattern]) => pattern.test(detail));
  return match ? match[1] : detail;
}

let state = null;

/** The one core field Brain asks for. */
const BRAIN_KEY = 'OPENROUTER_API_KEY';

/** Re-read `/api/state`; every renderer here works from the latest answer. */
export async function load() {
  state = await get('/api/state');
  return state;
}

function groupsOf(source) {
  return ((source && source.catalog && source.catalog.groups) || []);
}

/** Where Brain's entry-time connection test reports, under its field. */
let brainCheck = null;


/**
 * The OpenRouter key on the landing card: the one key Rumi needs, pasted before
 * the plug-in screen. Same field, same save and probe as Brain's.
 */
export function renderBrainField(host, onChange, context) {
  clear(host);
  brainCheck = null;
  if (context && context.capabilities && !context.capabilities.credentials) return;
  const row = brainRow();
  if (!row) return;
  // A fresh save reports in the field itself, so the entry check steps aside.
  const saved = (event) => {
    if (brainCheck) clear(brainCheck.node);
    onChange(event);
  };
  const node = el('div', { class: 'brain__check' });
  const card = field(row, { bare: true, onChange: saved, placeholder: 'Paste key' });
  brainCheck = { node, card, onChange };
  host.append(card, node);
}

function brainRow(source = state) {
  const core = groupsOf(source).find((group) => group.id === REQUIRED_GROUP);
  return core ? core.rows.find((item) => item.key === BRAIN_KEY) : null;
}

/** Is the OpenRouter key in `.env` already (so it can be tested without a paste)? */
export function brainKeySet(source = state) {
  const row = brainRow(source);
  return Boolean(row && row.set === true);
}

/**
 * Test the saved OpenRouter key without asking for it again -- the same probe a
 * save runs. A failure shows its message under the field with "Test again".
 *
 * @returns {Promise<{probe: string, ok: boolean}>}
 */
export async function checkBrain() {
  const probe = PROBE_FOR[BRAIN_KEY];
  const target = brainCheck;
  if (target) {
    clear(target.node);
    target.node.append(verdict('busy', 'Testing the saved key…'));
  }
  let ok = false;
  let detail = '';
  try {
    const result = await post(`/api/probe/${probe}`, {});
    ok = Boolean(result.ok);
    detail = humanise(result.detail, result.ok) || (ok ? 'Connected' : 'Could not connect');
  } catch (error) {
    detail = error.message;
  }
  if (target && target === brainCheck) {
    clear(target.node);
    target.card.setAttribute('data-state', ok ? 'ok' : 'bad');
    if (ok) {
      target.node.append(verdict('ok', detail));
    } else {
      const again = el('button', { class: 'btn btn--small', type: 'button', text: 'Test again' });
      again.addEventListener('click', async () => {
        again.disabled = true;
        target.onChange({ key: BRAIN_KEY, probe, pending: true });
        const retry = await checkBrain();
        target.onChange({ key: BRAIN_KEY, ...retry });
      });
      target.node.append(verdict('bad', detail), el('div', { class: 'actions brain__again' }, [again]));
    }
  }
  return { probe, ok };
}

/** The pill text for one ability. */
function pillFor(item) {
  if (item.guide) return 'IN CONSOLE';
  // Key saved, but switched off on the console's Features page.
  if (item.paused) return 'SWITCHED OFF';
  if (item.on) return 'ON';
  if (item.partial) return 'NEEDS MORE';
  // Reply out loud while Soniox speaks: a backup voice, not a missing key.
  if (item.optional) return 'OPTIONAL';
  return 'ADD KEY';
}

function stateFor(item) {
  if (item.guide) return 'console';
  if (item.paused) return 'partial';
  if (item.on) return 'on';
  if (item.partial) return 'partial';
  return 'off';
}

const idOf = (item) => (item.keys || []).join('+');

/** A picture for each optional ability, by its first key. Decoration only. */
const ABILITY_EMOJI = {
  SONIOX_API_KEY: '🎙️',
  ELEVENLABS_API_KEY: '🔊',
  AZURE_SPEECH_KEY: '🗣️',
  UPLIFT_API_KEY: '🌏',
  GAMMA_API_KEY: '📊',
  KIE_API_KEY: '🎬',
  SLACK_BOT_TOKEN: '💼',
  DISCORD_BOT_TOKEN: '🎮',
  MATRIX_HOMESERVER_URL: '🧩',
  AXIOM_TOKEN: '📈',
  AXIOM_DATASET: '📈',
  DATABASE_URL: '🐘',
  SUPABASE_URL: '⚡',
};

/** The optional group the database cards live in. */
const DATABASE_GROUP = 'advanced';

/**
 * A database card that is in use: the catalogue lists its keys as required rows
 * and drops the card, so rebuild it from `databaseCards` and those rows. It
 * stays an optional ability: the built-in database needs none of this.
 */
function chosenDatabaseCards(source) {
  const core = groupsOf(source).find((group) => group.id === REQUIRED_GROUP);
  const rows = new Map(((core && core.rows) || []).map((row) => [row.key, row]));
  return ((source && source.databaseCards) || [])
    .filter((card) => card.keys.every((key) => rows.has(key)))
    .map((card) => {
      const cardRows = card.keys.map((key) => rows.get(key));
      const set = cardRows.filter((row) => row.set).length;
      return { ...card, rows: cardRows, on: set === cardRows.length, partial: set > 0 && set < cardRows.length };
    });
}

/**
 * Every optional ability as it stands now, by id. Choosing Supabase or your own
 * Postgres moves that card's keys into the required rows and drops the card
 * from the optional list, so it is rebuilt from those rows: on once every key
 * is set, needing more while only some are.
 */
function abilitiesNow(source) {
  const now = new Map();
  for (const group of groupsOf(source)) {
    if (group.id === REQUIRED_GROUP) continue;
    for (const item of group.abilities || []) now.set(idOf(item), item);
  }
  const core = groupsOf(source).find((group) => group.id === REQUIRED_GROUP);
  const rows = new Map(((core && core.rows) || []).map((row) => [row.key, row]));
  return {
    get(id) {
      if (now.has(id)) return now.get(id);
      const keys = id.split('+');
      if (!keys.every((key) => rows.has(key))) return null;
      const set = keys.filter((key) => rows.get(key).set);
      return { on: set.length === keys.length, partial: set.length > 0 && set.length < keys.length };
    },
  };
}

/**
 * Optional abilities, inline: one button per ability, one open at a time.
 *
 * Built once; `update(source)` repaints pills and the counter from a fresh
 * `/api/state` without closing the open item or wiping its verdicts.
 *
 * @param {HTMLElement} host
 * @param {(event: object) => void} onChange called after any save in an item
 * @returns {{update: (source: object) => {on: number, total: number}, counts: () => {on: number, total: number}}}
 */
export function renderAbilities(host, onChange, context) {
  clear(host);
  const items = new Map();
  if (context && context.capabilities && !context.capabilities.credentials) {
    host.append(fallbackNotice());
    return { update: () => ({ on: 0, total: 0 }), counts: () => ({ on: 0, total: 0 }) };
  }

  const closeOthers = (keep) => {
    for (const entry of items.values()) {
      if (entry !== keep) setOpen(entry, false);
    }
  };

  // Open one ability from elsewhere on the page (the voice switch's "Go to
  // Reply out loud"), scrolled into view with its key field focused.
  const openAbility = (id) => {
    const entry = items.get(id);
    if (!entry) return false;
    closeOthers(entry);
    setOpen(entry, true);
    entry.node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const input = entry.body.querySelector('input');
    if (input) input.focus({ preventScroll: true });
    return true;
  };

  for (const group of groupsOf(state)) {
    if (group.id === REQUIRED_GROUP) continue;
    const abilities = [...(group.abilities || []), ...(group.id === DATABASE_GROUP ? chosenDatabaseCards(state) : [])];
    if (!abilities.length) continue;

    const list = el('div', { class: 'abilities' });
    for (const item of abilities) {
      const entry = abilityItem(item, onChange, openAbility);
      entry.button.addEventListener('click', () => {
        const opening = entry.body.hidden;
        closeOthers(entry);
        setOpen(entry, opening);
      });
      items.set(idOf(item), entry);
      list.append(entry.node);
    }
    host.append(el('div', { class: 'abilities-group' }, [
      el('h3', { class: 'abilities-group__title', text: group.title }),
      list,
    ]));
  }

  const counts = (source = state) => {
    const result = { on: 0, total: 0 };
    const now = abilitiesNow(source);
    for (const id of items.keys()) {
      const item = now.get(id);
      if (!item) continue;
      result.total += 1;
      if (item.on) result.on += 1;
    }
    return result;
  };

  return {
    counts,
    update(source) {
      const now = abilitiesNow(source);
      for (const [id, entry] of items) {
        const item = now.get(id);
        if (item) paintItem(entry, item);
      }
      return counts(source);
    },
  };
}

function setOpen(entry, open) {
  entry.body.hidden = !open;
  entry.node.classList.toggle('ability--open', open);
  entry.button.setAttribute('aria-expanded', String(open));
}

function paintItem(entry, item) {
  entry.node.setAttribute('data-state', stateFor(item));
  entry.pill.textContent = pillFor(item);
  if (entry.voice && item.voice) entry.voice.repaint(item.voice);
  if (entry.note) {
    entry.note.textContent = item.note || '';
    entry.note.hidden = !item.note;
  }
}

function abilityItem(item, onChange, openAbility) {
  const pill = el('span', { class: 'pill' });
  const emoji = ABILITY_EMOJI[(item.keys || [])[0]];
  const button = el('button', { class: 'ability-item', type: 'button' }, [
    el('span', { class: 'ability-item__name' }, [
      emoji ? el('span', { class: 'ability-item__emoji', text: emoji }) : null,
      el('span', { class: 'ability-item__title', text: item.title }),
    ]),
    pill,
  ]);
  button.setAttribute('aria-expanded', 'false');

  // The (i) says what the service is for without opening the item. Copy is the
  // catalogue's own: its `why`, the host its `where` points at, and the keys.
  const info = infoButton(`What does "${item.title}" do?`);
  const service = serviceOf(item.where);
  const keys = (item.rows || []).map((row) => row.key).join(', ');
  const tip = el('div', { class: 'info-tip' }, [
    item.why ? el('p', { text: item.why }) : null,
    el('p', {
      class: 'info-tip__meta',
      text: [service ? `Service: ${service}` : null, keys ? `Key: ${keys}` : null].filter(Boolean).join(' · '),
    }),
  ]);
  infoToggle(info, tip);

  const body = el('div', { class: 'ability__body' });
  body.hidden = true;
  // The `why` lives in the (i) tip above, so the open body is just the keys --
  // and, for a card that is optional right now, why it is.
  const note = el('p', { class: 'field__hint ability__note' });
  body.append(note);

  const voice = item.voice ? voiceSwitch(item.voice, onChange, openAbility) : null;
  if (item.guide) {
    body.append(el('p', { class: 'ability__note', text: "Set up from the console's Setup page after launch." }));
  } else {
    // Saving the Soniox key also writes the voice switch, so the default (on) takes effect with the key.
    const keySaved = voice ? (event) => { voice.writeDefault(); if (onChange) onChange(event); } : onChange;
    for (const row of item.rows) body.append(field(row, { hideWhere: true, onChange: keySaved }));
  }
  const where = whereLink(item.where);
  if (where) body.append(el('p', { class: 'field__hint ability__where' }, ['Get it at ', where]));
  if (voice) body.append(voice.node);

  const head = el('div', { class: 'ability__head' }, [button, info]);
  const node = el('div', { class: 'ability' }, [head, tip, body]);
  const entry = { node, button, body, pill, voice, note };
  paintItem(entry, item);
  return entry;
}

/**
 * "Also use Soniox for Rumi's voice": a switch under the Soniox key, on by default.
 * On, Soniox speaks Rumi's replies with the same key; off, Rumi speaks with
 * ElevenLabs. Its key is asked for once, on its own card (`voice.fallback.card`,
 * "Reply out loud"), so off shows a line saying whether that key is saved, with
 * a link that opens that card. Every flip is saved at once (TTS_PROVIDER), as a
 * key is.
 *
 * @param {object} voice the catalogue's `voice` for the Soniox card
 * @param {(id: string) => boolean} [openAbility] opens another ability card
 * @returns {{node: HTMLElement, writeDefault: () => Promise<void>, repaint: (voice: object) => void}}
 */
function voiceSwitch(voice, onChange, openAbility) {
  let chosen = Boolean(voice.chosen);
  let keySet = Boolean(voice.fallback && voice.fallback.set);
  const card = (voice.fallback && voice.fallback.card) || 'Reply out loud';
  const input = el('input', { type: 'checkbox', class: 'switch__input', id: `f-${voice.key}` });
  input.checked = Boolean(voice.on);
  const status = slot(el('div', { class: 'verdict', 'data-tone': 'idle' }));
  const hint = el('p', { class: 'field__hint' });

  const fallbackText = el('span');
  const go = el('button', { class: 'link-button', type: 'button' });
  go.addEventListener('click', () => {
    if (openAbility) openAbility(voice.fallback.key);
  });
  const fallback = el('p', { class: 'field__hint voice-switch__fallback' }, [fallbackText, ' ', go]);

  const paint = () => {
    hint.textContent = input.checked ? voice.hint : 'Rumi will speak with ElevenLabs.';
    fallback.hidden = input.checked;
    fallback.setAttribute('data-state', keySet ? 'ok' : 'empty');
    fallbackText.textContent = keySet ? `Its key is saved under ${card}.` : `Add its key under ${card} so spoken replies keep working.`;
    go.textContent = keySet ? 'Change it' : `Go to ${card}`;
  };

  const write = async () => {
    const value = input.checked ? voice.values.on : voice.values.off;
    input.disabled = true;
    status.set(verdict('busy', 'Saving…'));
    try {
      const result = await post('/api/env', { updates: { [voice.key]: value } });
      const problem = result.errors && result.errors[voice.key];
      if (problem) {
        status.set(verdict('bad', problem));
        return;
      }
      chosen = true;
      status.set(verdict('ok', input.checked ? 'Soniox will speak' : 'ElevenLabs will speak'));
      if (onChange) onChange({ key: voice.key, probe: null, ok: true });
    } catch (error) {
      status.set(verdict('bad', error.message));
    } finally {
      input.disabled = false;
    }
  };

  input.addEventListener('change', () => {
    paint();
    write();
  });
  paint();

  const node = el('div', { class: 'field voice-switch', 'data-state': 'ok' }, [
    el('label', { class: 'switch', htmlFor: input.id }, [
      input,
      el('span', { class: 'switch__track', 'aria-hidden': 'true' }),
      el('span', { class: 'field__label', text: voice.label }),
    ]),
    hint,
    status.node,
    fallback,
  ]);

  return {
    node,
    // The first Soniox key saved writes the switch as it stands (on, unless flipped), so the default is
    // real in `.env` and not only on screen. After that only a flip writes it.
    async writeDefault() {
      if (!chosen) await write();
    },
    // A fresh /api/state: the ElevenLabs key may have been saved on its own card since.
    repaint(next) {
      keySet = Boolean(next && next.fallback && next.fallback.set);
      paint();
    },
  };
}

export function field(row, options = {}) {
  // A real form per field: browsers and password managers expect a credential
  // input to live in one, and it gives Enter-to-submit without a key handler.
  // autocomplete off: these are service API keys, not sign-in credentials, and a
  // browser offering to remember one is noise at best.
  const card = el('form', { class: 'field', autocomplete: 'off', 'data-state': row.set ? 'ok' : 'empty' });
  const secret = row.classification === 'secret';
  const input = el('input', {
    type: secret ? 'password' : 'text',
    // "new-password" on the secrets stops browsers offering a saved login for a
    // field that wants a service API key; "off" does the same for the rest.
    autocomplete: secret ? 'new-password' : 'off',
    placeholder: row.set ? row.display : (options.placeholder || 'Not set'),
    id: `f-${row.key}`,
  });

  const status = slot(el('div', { class: 'verdict', 'data-tone': 'idle' }));

  const save = el('button', { class: 'btn btn--small', type: 'submit', text: 'Save' });
  card.addEventListener('submit', (event) => {
    event.preventDefault();
    saveField({ row, input, card, status, save, onChange: options.onChange });
  });

  // The catalogue falls back to the variable name when a row has no friendly
  // label. Printing that beside the key chip says the same thing twice, so the
  // chip alone carries it.
  const named = row.label && row.label !== row.key;

  // `bare`: the card around it already names and explains the key.
  mount(
    card,
    options.bare ? null : el('div', { class: 'field__head' }, [
      named ? el('span', { class: 'field__label', text: row.label }) : null,
      el('span', { class: 'field__key', text: row.key }),
    ]),
    !options.bare && row.hint ? el('p', { class: 'field__hint', text: row.hint }) : null,
    el('div', { class: 'field__row' }, [input, save]),
    options.hideWhere ? null : whereLink(row.where),
    status.node,
  );
  return card;
}

export async function saveField({ row, input, card, status, save, onChange }) {
  const value = input.value.trim();
  if (!value) return;

  save.disabled = true;
  status.set(verdict('busy', 'Saving…'));

  try {
    const result = await post('/api/env', { updates: { [row.key]: value } });
    const problem = result.errors && result.errors[row.key];
    if (problem) {
      card.setAttribute('data-state', 'bad');
      status.set(verdict('bad', problem));
      return;
    }
    input.value = '';
    input.placeholder = 'Saved';
    const tested = await testConnection({ row, card, status });
    if (onChange) onChange({ key: row.key, ...tested });
  } catch (error) {
    card.setAttribute('data-state', 'bad');
    status.set(verdict('bad', error.message));
  } finally {
    save.disabled = false;
  }
}

/** Save then check: a value that is well-formed but wrong is the common case. */
async function testConnection({ row, card, status }) {
  // Required keys use Rumi's own checks; optional ones the launcher's, which
  // the server lists in /api/state.
  const probe = PROBE_FOR[row.key] || (state && state.probeFor && state.probeFor[row.key]);
  if (!probe) {
    card.setAttribute('data-state', 'ok');
    status.set(verdict('ok', 'Saved'));
    return { probe: null, ok: true };
  }

  status.set(verdict('busy', 'Testing the connection…'));
  const result = await post(`/api/probe/${probe}`, {});
  const detail = humanise(result.detail, result.ok) || (result.ok ? 'Connected' : 'Could not connect');
  card.setAttribute('data-state', result.ok ? 'ok' : 'bad');
  status.set(verdict(result.ok ? 'ok' : 'bad', detail));
  return { probe, ok: Boolean(result.ok) };
}

function fallbackNotice() {
  return el('div', { class: 'notice notice--bad' }, [
    el('b', { text: 'Settings are unavailable here.' }),
    el('p', {
      text: 'Close this and run Terminal setup from the Pinokio sidebar instead — it does the same job.',
    }),
  ]);
}
