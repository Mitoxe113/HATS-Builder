'use strict';

/* global api, window */

// ── Globaler Zustand ────────────────────────────────────────────────────────
const state = {
  components: [],
  categories: [],
  entryOrder: [],
  entryHints: {},
  settings: null,
  releases: {},
  hos: null,
  building: false,
  copying: false,
  drives: [],
  lang: 'de',
  appVersion: '',
  search: '',
};

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

// ── Übersetzung ─────────────────────────────────────────────────────────────
// Unterstützte Sprachen an einer Stelle. Eine weitere Sprache braucht nur einen
// Eintrag hier plus die Texte in i18n.js und main/messages.js.
const LANGS = [
  { code: 'de', label: 'Deutsch', locale: 'de-DE' },
  { code: 'en', label: 'English', locale: 'en-GB' },
];
const isLang = (code) => LANGS.some((l) => l.code === code);
const localeOf = (code) => (LANGS.find((l) => l.code === code) || LANGS[0]).locale;

function t(key, ...args) {
  const dict = window.I18N[state.lang] || window.I18N.de;
  let s = dict[key] != null ? dict[key] : window.I18N.de[key] != null ? window.I18N.de[key] : key;
  args.forEach((a, i) => {
    s = s.split(`{${i}}`).join(String(a));
  });
  return s;
}

// Wählt aus einem { de, en }-Objekt (oder gibt einen String direkt zurück)
function pick(obj) {
  if (obj == null) return '';
  if (typeof obj === 'string') return obj;
  return obj[state.lang] != null ? obj[state.lang] : obj.de != null ? obj.de : '';
}

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll('[data-i18n]').forEach((n) => {
    n.textContent = t(n.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((n) => {
    n.innerHTML = t(n.dataset.i18nHtml);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((n) => {
    n.placeholder = t(n.dataset.i18nPh);
  });
  document.querySelectorAll('[data-i18n-aria]').forEach((n) => {
    n.setAttribute('aria-label', t(n.dataset.i18nAria));
  });
  document.querySelectorAll('.lang-opt').forEach((b) => {
    b.classList.toggle('active', b.dataset.lang === state.lang);
  });
  if (state.appVersion) {
    $('#app-version').textContent = t('settings.version', state.appVersion);
    const sv = $('#settings-version');
    if (sv) sv.textContent = t('settings.version', state.appVersion);
  }
  renderUpdateButton();
}

function setLanguage(lang) {
  if (!isLang(lang) || lang === state.lang) return;
  state.lang = lang;
  state.settings.language = lang;
  saveSettings();
  applyI18n();
  // Alle dynamisch erzeugten Bereiche neu aufbauen
  renderComponents();
  renderReleaseStatus();
  renderHos();
  renderHekate();
  renderBuildSummary();
  renderDrives();
}

// Electron stellt jedem Fehler aus dem Hauptprozess einen technischen Vorspann
// voran: "Error invoking remote method 'sd:copy': Error: …". Den soll niemand
// lesen müssen, die eigentliche Meldung steht dahinter.
function fehlertext(err) {
  const roh = String((err && err.message) || err || '');
  const ohneKanal = roh.replace(/^Error invoking remote method '[^']*':\s*/, '');
  // Danach steht oft noch der Fehlertyp davor ("Error: ", "TypeError: ")
  return ohneKanal.replace(/^[A-Za-z]*Error:\s*/, '').trim() || roh;
}

// Höchstens so viele Meldungen gleichzeitig. Wer schnell mehrere Komponenten
// anklickt, soll keinen Turm aus Hinweisen bekommen.
const MAX_TOASTS = 3;

function toast(message, kind = 'info', ms = 5000, titel = null) {
  const host = $('#toasts');
  while (host.children.length >= MAX_TOASTS) host.firstChild.remove();

  const node = el('div', `toast ${kind}`);
  if (titel) node.appendChild(el('div', 'toast-title', titel));
  if (message) node.appendChild(el('div', 'toast-body', message));
  host.appendChild(node);

  setTimeout(() => {
    node.classList.add('toast-out');
    // Erst nach der Ausblend-Animation aus dem Dokument nehmen
    setTimeout(() => node.remove(), 220);
  }, ms);
}

// Hebt Karten kurz hervor, damit eine automatische Änderung nicht unbemerkt
// bleibt. Muss nach renderComponents laufen, die Karten werden dort neu gebaut.
function flashCards(ids) {
  for (const cid of ids) {
    const card = document.querySelector(`.comp-card[data-id="${cid}"]`);
    if (!card) continue;
    card.classList.remove('flash');
    void card.offsetWidth; // erzwingt einen Neuaufbau, sonst startet die Animation nicht erneut
    card.classList.add('flash');
  }
}

function fmtBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 2 ** (10 * i)).toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
}

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(localeOf(state.lang), { day: '2-digit', month: 'short', year: 'numeric' });
}

function saveSettings() {
  api.saveSettings(state.settings).catch(() => {});
}

// ── Navigation ──────────────────────────────────────────────────────────────
function initNav() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      btn.classList.add('active');
      $(`#view-${btn.dataset.view}`).classList.add('active');
      if (btn.dataset.view === 'build') refreshDrives();
    });
  });
}

// ── Komponenten-Ansicht ─────────────────────────────────────────────────────
const nameOf = (cid) => (state.components.find((c) => c.id === cid) || {}).name || cid;

function isSelected(id) {
  const comp = state.components.find((c) => c.id === id);
  return comp.required || state.settings.selected.includes(id);
}

function setSelected(id, on) {
  const set = new Set(state.settings.selected);
  const comp = state.components.find((c) => c.id === id);
  const compOf = (cid) => state.components.find((c) => c.id === cid);
  // Was die App von sich aus mitgeschaltet hat. Wird am Ende zu EINER Meldung
  // zusammengefasst, statt für jede Abhängigkeit eine eigene zu zeigen.
  const mitgezogen = [];

  if (on) {
    // Abhängigkeiten rekursiv mit aktivieren (auch Abhängigkeiten von Abhängigkeiten)
    const addWithDeps = (cid, isRoot) => {
      if (set.has(cid)) return;
      set.add(cid);
      if (!isRoot) mitgezogen.push(cid);
      for (const dep of (compOf(cid) || {}).requires || []) addWithDeps(dep, false);
    };
    addWithDeps(id, true);
    // Konflikte nur melden, nicht erzwingen
    for (const other of comp.conflicts || []) {
      if (set.has(other)) toast(t('conflict.warn', comp.name, nameOf(other)), 'info', 6500);
    }
  } else {
    set.delete(id);
    // Kaskadierend alles deaktivieren, dessen Abhängigkeiten nicht mehr erfüllt sind
    let changed = true;
    while (changed) {
      changed = false;
      for (const other of state.components) {
        if (!set.has(other.id)) continue;
        if ((other.requires || []).some((dep) => !set.has(dep))) {
          set.delete(other.id);
          mitgezogen.push(other.id);
          changed = true;
        }
      }
    }
  }

  state.settings.selected = [...set];
  saveSettings();
  renderComponents();
  renderBuildSummary();

  const namen = mitgezogen.map(nameOf).join(', ');
  if (on) {
    toast(
      namen ? t('deps.alsoEnabled', namen) : '',
      'success',
      namen ? 5000 : 2200,
      t('deps.added', comp.name)
    );
  } else if (namen) {
    // Beim Abwählen nur melden, wenn wirklich etwas mit herausgefallen ist
    toast(t('deps.alsoDisabled', namen), 'info', 5000, t('deps.removed', comp.name));
  }
  // Die mitgezogenen Karten kurz aufleuchten lassen, damit die Änderung auffällt
  if (mitgezogen.length) flashCards(mitgezogen);
}

function releaseBadge(id) {
  const rel = state.releases[id];
  if (!rel) return el('span', 'badge loading', t('badge.loading'));
  if (!rel.ok) {
    const badge = el('span', 'badge error', rel.rateLimited ? t('badge.rateLimit') : t('badge.unreachable'));
    badge.title = rel.error || '';
    return badge;
  }
  const wrap = el('span');
  // "offline" nur, wenn GitHub wirklich nicht erreichbar war. Hat GitHub für
  // dieses eine Repo abgelehnt, ist es der gespeicherte Stand, und der Grund
  // steht im Tooltip.
  const zusatz = !rel.stale ? '' : rel.staleOffline ? t('badge.offline') : t('badge.cached');
  const version = el('span', 'badge version', rel.tag + zusatz);
  // Die Release-Notizen holen wir ohnehin mit, also auch anzeigen
  version.title =
    rel.stale && !rel.staleOffline && rel.staleReason
      ? rel.staleReason
      : rel.body
        ? t('notes.hint')
        : rel.name || '';
  if (rel.body || rel.htmlUrl) {
    version.classList.add('clickable');
    version.addEventListener('click', () => showNotes(id));
  }
  wrap.appendChild(version);
  if (rel.publishedAt) wrap.appendChild(el('span', 'badge date', fmtDate(rel.publishedAt)));
  // Das Release ist da, enthält aber nicht mehr die Datei, die wir brauchen
  if (rel.assetMissing) {
    const warnung = el('span', 'badge error', t('badge.assetMissing'));
    warnung.title = t('badge.assetMissing.title');
    wrap.appendChild(warnung);
  }
  return wrap;
}

// Sucht in Name, Repo und Beschreibung
function matchesSearch(comp) {
  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  return `${comp.name} ${comp.repo} ${pick(comp.description)}`.toLowerCase().includes(q);
}

function renderComponents() {
  const host = $('#component-sections');
  host.textContent = '';
  let shown = 0;

  for (const cat of state.categories) {
    const comps = state.components.filter((c) => c.category === cat.id && matchesSearch(c));
    if (!comps.length) continue;
    shown += comps.length;

    const section = el('div', 'comp-section');
    const head = el('div', 'comp-section-head');
    head.appendChild(el('h2', null, pick(cat.name)));
    head.appendChild(el('span', null, pick(cat.hint)));
    section.appendChild(head);

    const grid = el('div', 'comp-grid');
    for (const comp of comps) {
      const on = isSelected(comp.id);
      const card = el('div', `comp-card${on ? ' enabled' : ' disabled-card'}`);
      card.dataset.id = comp.id;

      const headRow = el('div', 'comp-head');
      const nameWrap = el('div');
      nameWrap.appendChild(el('div', 'comp-name', comp.name));
      const repoLink = el('a', 'comp-repo', comp.repo);
      repoLink.href = '#';
      repoLink.title = `github.com/${comp.repo}`;
      repoLink.addEventListener('click', (e) => {
        e.preventDefault();
        api.openExternal(`https://github.com/${comp.repo}`);
      });
      nameWrap.appendChild(repoLink);
      headRow.appendChild(nameWrap);

      const toggleLabel = el('label', 'toggle');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = on;
      checkbox.disabled = !!comp.required;
      checkbox.addEventListener('change', () => setSelected(comp.id, checkbox.checked));
      toggleLabel.appendChild(checkbox);
      toggleLabel.appendChild(el('span', 'toggle-track'));
      headRow.appendChild(toggleLabel);
      card.appendChild(headRow);

      card.appendChild(el('div', 'comp-desc', pick(comp.description)));

      // Abhängigkeiten offen hinschreiben. Dann überrascht es niemanden, wenn
      // beim Anklicken noch etwas mit aktiviert wird.
      const braucht = (comp.requires || []).map(nameOf);
      if (braucht.length) {
        card.appendChild(el('div', 'comp-needs', t('comp.needs', braucht.join(', '))));
      }

      const foot = el('div', 'comp-foot');
      const left = el('div', 'comp-foot-badges');
      left.appendChild(releaseBadge(comp.id));
      foot.appendChild(left);
      const right = el('div', 'comp-foot-badges');
      if (comp.required) right.appendChild(el('span', 'badge required', t('badge.required')));
      if (comp.tag === 'sigpatch') {
        const b = el('span', 'badge tag', t('tag.sigpatch'));
        b.title = t('tag.sigpatch.title');
        right.appendChild(b);
      }
      if (comp.tag === 'thirdparty') {
        const b = el('span', 'badge tag', t('tag.thirdparty'));
        b.title = t('tag.thirdparty.title');
        right.appendChild(b);
      }
      foot.appendChild(right);
      card.appendChild(foot);

      grid.appendChild(card);
    }
    section.appendChild(grid);
    host.appendChild(section);
  }

  if (!shown) host.appendChild(el('div', 'empty-hint', t('comp.noResults', state.search.trim())));

  $('#nav-badge-components').textContent = state.components.filter((c) => isSelected(c.id)).length;
}

// ── Release-Notizen ─────────────────────────────────────────────────────────
let notesRepoUrl = '';

function showNotes(id) {
  const comp = state.components.find((c) => c.id === id);
  const rel = state.releases[id];
  if (!comp || !rel) return;
  notesRepoUrl = rel.htmlUrl || `https://github.com/${comp.repo}`;
  $('#notes-title').textContent = `${comp.name} ${rel.tag || ''}`.trim();
  // textContent, damit fremder Markdown-Text niemals als HTML landet
  $('#notes-body').textContent = (rel.body || '').trim() || t('notes.none');
  $('#notes-modal').hidden = false;
}

// Zeigt die Zusammenfassungs-Statusleiste anhand von state.releases
function renderReleaseStatus() {
  const status = $('#release-status');
  const all = Object.values(state.releases);
  if (!all.length) {
    status.className = 'release-status';
    return;
  }
  // Ein Problem, das nur ein einzelnes Repo betrifft (gesperrt, gelöscht, 404),
  // ist etwas anderes als offline oder Rate-Limit. Früher lief beides in einen
  // Topf, und ein einziges gesperrtes Repo ließ die App dauerhaft "offline"
  // melden. Ältere Ergebnisse ohne die Flags gelten wie bisher als offline.
  const nurDiesesRepo = (r) =>
    !r.ok ? !r.rateLimited && r.offline === false : r.stale && !r.staleRateLimited && r.staleOffline === false;
  const failed = all.filter((r) => !r.ok && !nurDiesesRepo(r)).length;
  const stale = all.filter((r) => r.ok && r.stale && !nurDiesesRepo(r)).length;
  const rateLimitMsg =
    (all.find((r) => !r.ok && r.rateLimited) || {}).error ||
    (all.find((r) => r.ok && r.stale && r.staleRateLimited) || {}).staleReason;
  // Nur ausgewählte Komponenten zählen hier: Ein unpassendes Release bei etwas,
  // das gar nicht ins Pack soll, ist für den Moment kein Grund zur Warnung.
  const ausgewaehlt = (id) => state.components.some((c) => c.id === id) && isSelected(id);
  const unpassend = Object.entries(state.releases)
    .filter(([id, r]) => r.ok && r.assetMissing && ausgewaehlt(id))
    .map(([id]) => nameOf(id));
  const repoProbleme = Object.entries(state.releases).filter(([id, r]) => nurDiesesRepo(r) && ausgewaehlt(id));
  if (failed) {
    status.className = 'release-status visible warn';
    status.textContent = rateLimitMsg ? t('status.failed', failed, rateLimitMsg) : t('status.failedGeneric', failed);
  } else if (unpassend.length) {
    status.className = 'release-status visible warn';
    status.textContent = t('status.assetMissing', unpassend.join(', '));
  } else if (repoProbleme.length) {
    const [, erstes] = repoProbleme[0];
    status.className = 'release-status visible warn';
    status.textContent = t(
      'status.repoProblem',
      repoProbleme.map(([id]) => nameOf(id)).join(', '),
      erstes.ok ? erstes.staleReason : erstes.error
    );
  } else if (stale) {
    status.className = 'release-status visible warn';
    status.textContent = rateLimitMsg ? t('status.staleRate', rateLimitMsg) : t('status.staleOffline');
  } else {
    status.className = 'release-status visible info';
    const newest = all
      .filter((r) => r.ok && r.publishedAt)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
    status.textContent = newest ? t('status.allCurrent', fmtDate(newest.publishedAt)) : t('status.allCurrentNoDate');
  }
}

// ── Firmware-Abgleich ───────────────────────────────────────────────────────
// Zeigt, bis zu welcher Switch-Firmware Atmosphère reicht und was Nintendo
// zuletzt veröffentlicht hat. Hinkt Atmosphère hinterher, wird daraus eine
// Warnung, denn ein Firmware-Update verbrennt Fuses und lässt sich nicht
// zurücknehmen.
function renderHos() {
  const panel = $('#hos-panel');
  const info = state.hos;
  // Ohne wenigstens eine der beiden Zahlen sagt der Kasten nichts Nützliches
  if (!info || (!info.supported && !info.latest)) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  panel.classList.toggle('warn', Boolean(info.behind));

  $('#hos-supported-label').textContent = info.atmosphere
    ? t('hos.supportedLabel', info.atmosphere)
    : t('hos.supportedLabelPlain');
  $('#hos-supported').textContent = info.supported || t('hos.unknown');
  $('#hos-latest').textContent = info.latest || t('hos.unknown');

  let hinweis;
  if (info.behind) hinweis = t('hos.behind', info.latest, info.supported);
  else if (info.supported && info.latest) hinweis = t('hos.ok');
  else hinweis = t('hos.partial');
  // Kommen die Zahlen aus dem Zwischenspeicher, darf das nicht verschwiegen
  // werden. Ein "du kannst aktualisieren" auf veralteter Grundlage kostet im
  // schlimmsten Fall die CFW.
  if (info.stale) hinweis += ` ${t('hos.stale')}`;
  $('#hos-hint').textContent = hinweis;
}

async function checkHos(force) {
  try {
    state.hos = await api.checkHos(force);
  } catch {
    state.hos = null;
  }
  renderHos();
}

async function checkReleases(force) {
  const btn = $('#btn-check-updates');
  const status = $('#release-status');
  btn.disabled = true;
  btn.querySelector('svg').classList.add('spin');
  status.className = 'release-status visible info';
  status.textContent = t('status.checking');

  try {
    state.releases = await api.checkReleases(force);
    renderReleaseStatus();
  } catch (err) {
    status.className = 'release-status visible warn';
    status.textContent = t('status.checkFailed', fehlertext(err));
  } finally {
    btn.disabled = false;
    btn.querySelector('svg').classList.remove('spin');
    renderComponents();
    renderBuildSummary();
  }
}

// ── Hekate-Ansicht ──────────────────────────────────────────────────────────
const HEKATE_GENERAL = [
  { key: 'autoboot', type: 'select', nameKey: 'gen.autoboot', descKey: 'gen.autoboot.desc' },
  { key: 'bootwait', type: 'slider', min: 0, max: 20, unit: 's', nameKey: 'gen.bootwait', descKey: 'gen.bootwait.desc' },
  { key: 'autonogc', type: 'toggle', nameKey: 'gen.autonogc', descKey: 'gen.autonogc.desc' },
  { key: 'autohosoff', type: 'toggle', nameKey: 'gen.autohosoff', descKey: 'gen.autohosoff.desc' },
  { key: 'updater2p', type: 'toggle', nameKey: 'gen.updater2p', descKey: 'gen.updater2p.desc' },
  { key: 'bootprotect', type: 'toggle', nameKey: 'gen.bootprotect', descKey: 'gen.bootprotect.desc' },
];

function hekateConf() {
  return state.settings.hekate;
}

function enabledEntries() {
  return state.entryOrder.filter((k) => hekateConf().entries[k].enabled);
}

function renderBootEntries() {
  const host = $('#boot-entries');
  host.textContent = '';
  for (const key of state.entryOrder) {
    const entry = hekateConf().entries[key];
    const row = el('div', 'boot-entry');

    const toggleLabel = el('label', 'toggle');
    toggleLabel.style.marginLeft = '0';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = entry.enabled;
    checkbox.addEventListener('change', () => {
      // Mindestens ein Boot-Eintrag muss aktiv bleiben (sonst leeres Boot-Menü)
      if (!checkbox.checked) {
        const othersOn = state.entryOrder.some((k) => k !== key && hekateConf().entries[k].enabled);
        if (!othersOn) {
          checkbox.checked = true;
          toast(t('bootentry.minOne'), 'info', 4000);
          return;
        }
      }
      entry.enabled = checkbox.checked;
      // Zeigt Autoboot auf einen jetzt deaktivierten Eintrag → zurück aufs Menü
      const target = hekateConf().autoboot;
      if (target && !(hekateConf().entries[target] || {}).enabled) hekateConf().autoboot = '';
      saveSettings();
      renderHekate();
    });
    toggleLabel.appendChild(checkbox);
    toggleLabel.appendChild(el('span', 'toggle-track'));
    row.appendChild(toggleLabel);

    const body = el('div', 'boot-entry-body');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = entry.name;
    nameInput.maxLength = 60;
    nameInput.disabled = !entry.enabled;
    nameInput.addEventListener('input', () => {
      entry.name = nameInput.value;
      saveSettings();
      renderAutobootOptions();
      updateIniPreview();
    });
    body.appendChild(nameInput);
    body.appendChild(el('div', 'boot-entry-hint', pick(state.entryHints[key])));
    row.appendChild(body);

    host.appendChild(row);
  }
}

function renderAutobootOptions() {
  const select = $('#setting-autoboot');
  if (!select) return;
  select.textContent = '';
  const optMenu = el('option', null, t('autoboot.showMenu'));
  optMenu.value = '';
  select.appendChild(optMenu);
  // Werte sind Eintrags-SCHLÜSSEL (nicht Positionen) – so bleibt die Auswahl
  // stabil, auch wenn andere Einträge de-/aktiviert werden.
  enabledEntries().forEach((key) => {
    const opt = el('option', null, hekateConf().entries[key].name || t('autoboot.unnamed'));
    opt.value = key;
    select.appendChild(opt);
  });
  select.value = hekateConf().autoboot || '';
}

// Baut das Bedienelement einer Einstellungs-Zeile: Auswahl, Regler oder Schalter.
// Jede Änderung schreibt in die Hekate-Config, speichert und ruft afterChange.
function buildControl(setting, afterChange) {
  const commit = (value) => {
    hekateConf()[setting.key] = value;
    saveSettings();
    if (afterChange) afterChange();
  };

  if (setting.type === 'select') {
    const select = document.createElement('select');
    select.id = `setting-${setting.key}`; // eindeutig, auch bei mehreren Auswahlfeldern
    // Wert ist ein Eintrags-Schlüssel oder '' für das Menü
    select.addEventListener('change', () => commit(select.value));
    return select;
  }

  if (setting.type === 'slider') {
    const wrap = el('div', 'slider-wrap');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = setting.min;
    slider.max = setting.max;
    slider.value = hekateConf()[setting.key];
    const value = el('span', 'slider-value', `${slider.value}${setting.unit}`);
    slider.addEventListener('input', () => {
      value.textContent = `${slider.value}${setting.unit}`;
      commit(Number(slider.value));
    });
    wrap.appendChild(slider);
    wrap.appendChild(value);
    return wrap;
  }

  const toggleLabel = el('label', 'toggle');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = Boolean(hekateConf()[setting.key]);
  checkbox.addEventListener('change', () => {
    // Manche Schalter schützen vor etwas. Wer so einen abschaltet, bekommt
    // vorher zu lesen, worauf er sich einlässt, und muss es bestätigen.
    if (!checkbox.checked && setting.confirmOffKey && !confirm(t(setting.confirmOffKey))) {
      checkbox.checked = true;
      return;
    }
    commit(checkbox.checked);
  });
  toggleLabel.appendChild(checkbox);
  toggleLabel.appendChild(el('span', 'toggle-track'));
  return toggleLabel;
}

// Rendert eine Gruppe von Einstellungen als Zeilen mit Name, Beschreibung und
// Bedienelement. Eine neue Gruppe braucht damit nur eine Liste und diesen Aufruf.
function renderSettingRows(host, settings, afterChange) {
  host.textContent = '';
  for (const setting of settings) {
    const row = el('div', 'setting-row');
    const info = el('div', 'setting-info');
    info.appendChild(el('div', 'setting-name', t(setting.nameKey)));
    info.appendChild(el('div', 'setting-desc', t(setting.descKey)));
    row.appendChild(info);
    row.appendChild(buildControl(setting, afterChange));
    host.appendChild(row);
  }
}

function renderHekateGeneral() {
  renderSettingRows($('#hekate-general'), HEKATE_GENERAL, updateIniPreview);
  renderAutobootOptions();
}

let iniPreviewTimer = null;
function updateIniPreview() {
  clearTimeout(iniPreviewTimer);
  iniPreviewTimer = setTimeout(async () => {
    try {
      const ini = await api.previewHekateIni(hekateConf());
      const pre = $('#ini-preview');
      pre.textContent = '';
      for (const line of ini.split(/\r?\n/)) {
        const span = document.createElement('span');
        if (line.startsWith('#')) span.className = 'ini-comment';
        else if (line.startsWith('[')) span.className = 'ini-section';
        else if (line.includes('=')) span.className = 'ini-key';
        span.textContent = line;
        pre.appendChild(span);
        pre.appendChild(document.createTextNode('\n'));
      }
    } catch {
      /* Vorschau ist nicht kritisch */
    }
  }, 120);
}

// Wer die Sperre abschaltet, riskiert eine Konsolensperre. Deshalb hängt an
// beiden Schaltern eine Rückfrage.
function dnsOptions() {
  // Auf der sysMMC ist die Sperre nur dann wirklich kritisch, wenn dort auch
  // CFW startet. Wer die sysMMC sauber als OFW nutzt, geht dort legal online,
  // und eine Warnung wäre schlicht falsch.
  const cfwAufSys = (hekateConf().entries.cfw_sys || {}).enabled;
  return [
    { key: 'blockNintendoEmu', nameKey: 'dns.emu', descKey: 'dns.emu.desc', confirmOffKey: 'dns.emu.warnOff' },
    {
      key: 'blockNintendoSys',
      nameKey: 'dns.sys',
      descKey: 'dns.sys.desc',
      confirmOffKey: cfwAufSys ? 'dns.sys.warnOff' : null,
    },
  ];
}

function renderDnsBlock() {
  // Diese Schalter landen nicht in der INI, daher keine Vorschau-Aktualisierung
  renderSettingRows($('#dns-block'), dnsOptions());
}

function renderHekate() {
  renderBootEntries();
  renderHekateGeneral();
  renderDnsBlock();
  updateIniPreview();
}

// ── Erstellen & SD ──────────────────────────────────────────────────────────
function renderBuildSummary() {
  $('#output-dir').textContent = state.settings.outputDir;
  const host = $('#build-summary');
  host.textContent = '';
  for (const comp of state.components) {
    if (!isSelected(comp.id)) continue;
    const rel = state.releases[comp.id];
    const version = rel && rel.ok ? ` ${rel.tag}` : '';
    host.appendChild(el('span', `chip${comp.category === 'core' ? ' core' : ''}`, comp.name + version));
  }
}

function setBuildProgress(percent, label, count) {
  $('#build-progress').hidden = false;
  $('#progress-fill').style.width = `${Math.min(100, percent)}%`;
  if (label != null) $('#progress-step-label').textContent = label;
  if (count !== undefined) $('#progress-step-count').textContent = count;
}

function logLine(text, cls) {
  const log = $('#progress-log');
  const line = el('div', cls, text);
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

let currentStep = { step: 0, totalSteps: 1 };

function handleProgress(event) {
  if (event.type === 'step') {
    currentStep = event;
    const base = ((event.step - 1) / event.totalSteps) * 100;
    setBuildProgress(base, `${event.name}${event.version ? ` ${event.version}` : ''}`, `${event.step} / ${event.totalSteps}`);
    logLine(`▸ ${event.name}${event.version ? ` ${event.version}` : ''}`);
  } else if (event.type === 'log') {
    logLine(`  ${event.text}`);
  } else if (event.type === 'asset-progress') {
    const withinStep = event.total ? event.done / event.total : 0;
    const base = ((currentStep.step - 1 + withinStep * 0.9) / currentStep.totalSteps) * 100;
    setBuildProgress(base);
    $('#progress-step-label').textContent = `${event.asset}: ${fmtBytes(event.done)}${event.total ? ` / ${fmtBytes(event.total)}` : ''}`;
  } else if (event.type === 'update-progress') {
    // Ohne content-length ist die Gesamtgröße unbekannt, dann nur das Geladene zeigen
    $('#update-text').textContent = event.total
      ? t('update.downloading', fmtBytes(event.done), fmtBytes(event.total))
      : fmtBytes(event.done);
  } else if (event.type === 'sd-progress') {
    $('#sd-progress').hidden = false;
    $('#sd-progress-fill').style.width = `${(event.doneBytes / Math.max(1, event.totalBytes)) * 100}%`;
    $('#sd-progress-label').textContent = event.current;
    $('#sd-progress-count').textContent = t('sd.files', event.doneFiles, event.totalFiles);
  }
}

// Merkt sich, ob der Nutzer selbst abgebrochen hat. Das über die Fehlermeldung
// zu erkennen wäre falsch, sobald sie übersetzt ist.
let buildCancelled = false;
let copyCancelled = false;

async function build() {
  if (state.building) return;
  state.building = true;
  buildCancelled = false;
  const btn = $('#btn-build');
  const cancelBtn = $('#btn-build-cancel');
  btn.disabled = true;
  btn.querySelector('span').textContent = t('build.creating');
  cancelBtn.disabled = false;
  cancelBtn.textContent = t('action.cancel');
  cancelBtn.hidden = false;
  $('#build-result').hidden = true;
  $('#progress-log').textContent = '';
  setBuildProgress(0, t('build.prep'), '');
  renderDrives(); // während des Bauens darf nicht auf die Karte kopiert werden

  try {
    const summary = await api.buildPack({
      outputDir: state.settings.outputDir,
      selectedIds: state.settings.selected,
      hekateConfig: hekateConf(),
    });
    setBuildProgress(100, t('build.done'), '');
    logLine(t('build.logOk'), 'log-ok');

    const result = $('#build-result');
    result.hidden = false;
    result.textContent = '';
    result.appendChild(el('div', null, t('build.resultOk', summary.files, fmtBytes(summary.bytes))));
    result.appendChild(el('div', 'versions', summary.components.map((c) => `${c.name} ${c.version}`).join('  ·  ')));
    toast(t('toast.buildSuccess'), 'success');
    refreshDrives();
  } catch (err) {
    if (buildCancelled) {
      logLine(`✗ ${t('action.cancel')}`);
      toast(t('build.cancelled'), 'info', 9000);
    } else {
      logLine(`✗ ${fehlertext(err)}`);
      toast(t('toast.buildError', fehlertext(err)), 'error', 9000);
    }
  } finally {
    state.building = false;
    btn.disabled = false;
    btn.querySelector('span').textContent = t('build.create');
    $('#btn-build-cancel').hidden = true;
    renderDrives();
  }
}

async function refreshDrives() {
  try {
    state.drives = await api.listDrives();
  } catch {
    state.drives = [];
  }
  renderDrives();
}

// Rendert die Laufwerksliste aus state.drives (ohne neue Abfrage)
function renderDrives() {
  const host = $('#drive-list');
  host.textContent = '';

  if (!state.drives.length) {
    host.appendChild(el('div', 'empty-hint', t('sd.empty')));
    return;
  }

  for (const drive of state.drives) {
    const card = el('div', 'drive-card');

    const head = el('div', 'drive-head');
    head.appendChild(el('div', 'drive-letter', drive.letter));
    const info = el('div');
    info.appendChild(el('div', 'drive-name', drive.label));
    info.appendChild(el('div', 'drive-meta', t('sd.freeOf', fmtBytes(drive.free), fmtBytes(drive.size), drive.fileSystem)));
    head.appendChild(info);
    card.appendChild(head);

    const bar = el('div', 'drive-bar');
    const fill = el('div', 'drive-bar-fill');
    fill.style.width = `${drive.size ? ((drive.size - drive.free) / drive.size) * 100 : 0}%`;
    bar.appendChild(fill);
    card.appendChild(bar);

    if (!drive.fat32) {
      card.appendChild(el('div', 'drive-fs-warn', t('sd.fsWarn', drive.fileSystem)));
    }

    const btn = el('button', 'btn btn-secondary', t('sd.copyTo', drive.letter));
    // Der gesperrte Zustand kommt aus state, nicht aus einer gemerkten
    // Schaltfläche. Die Liste wird zwischendurch neu aufgebaut (Ansichtswechsel,
    // Sprachwechsel), und ein festgehaltener Knopf wäre dann längst ersetzt.
    btn.disabled = state.copying || state.building;
    btn.addEventListener('click', () => copyToDrive(drive));
    card.appendChild(btn);

    host.appendChild(card);
  }
}

async function copyToDrive(drive) {
  if (state.copying || state.building) return;
  const packDir = state.settings.outputDir;
  const info = await api.packInfo(packDir);
  if (!info) {
    toast(t('sd.needPack'), 'error');
    return;
  }
  if (info.complete === false) {
    // Text kommt aus dem Hauptprozess, damit er nur an einer Stelle gepflegt wird
    toast(info.incompleteMessage, 'error', 9000);
    return;
  }

  // Vorab nachsehen: passt es drauf, und welche eigenen Konfigurationsdateien
  // würden überschrieben? Beides gehört in die Rückfrage. Klappt die Vorschau
  // nicht, wird trotzdem weitergemacht, das Kopieren prüft selbst noch einmal.
  let pre = null;
  try {
    pre = await api.previewCopy({ packDir, driveLetter: drive.letter });
  } catch {
    pre = null;
  }
  if (pre && !pre.error && !pre.enoughSpace) {
    toast(t('sd.noSpace', fmtBytes(pre.neededBytes), fmtBytes(pre.freeBytes)), 'error', 12000);
    return;
  }

  let frage = t('sd.confirm', drive.letter, drive.label);
  if (pre && !pre.error) {
    frage += `\n\n${t('sd.confirmSpace', fmtBytes(pre.neededBytes), fmtBytes(pre.freeBytes))}`;
    if (pre.conflicts.length) {
      const liste = pre.conflicts.slice(0, 8).join('\n');
      const rest = pre.conflicts.length > 8 ? `\n… (+${pre.conflicts.length - 8})` : '';
      frage += `\n\n${t('sd.confirmConflicts', pre.conflicts.length, liste + rest)}`;
    }
  }
  if (!confirm(frage)) return;

  state.copying = true;
  copyCancelled = false;
  renderDrives(); // sperrt alle Kopier-Knöpfe
  const cancelBtn = $('#btn-sd-cancel');
  cancelBtn.disabled = false;
  cancelBtn.textContent = t('action.cancel');
  cancelBtn.hidden = false;
  $('#sd-progress').hidden = false;

  try {
    const result = await api.copyToDrive({ packDir, driveLetter: drive.letter });
    $('#sd-progress-label').textContent = t('build.done');
    toast(t('sd.copyDone', result.files, fmtBytes(result.bytes), drive.letter), 'success', 9000);
  } catch (err) {
    if (copyCancelled) toast(t('sd.cancelled'), 'info', 12000);
    else toast(t('sd.copyError', fehlertext(err)), 'error', 9000);
  } finally {
    state.copying = false;
    cancelBtn.hidden = true;
    renderDrives(); // gibt die Knöpfe wieder frei
  }
}

// ── Selbst-Update ────────────────────────────────────────────────────────────
let updateInfo = null;
let updateFile = null; // Pfad der bereits heruntergeladenen Datei
let tokenHinweisGezeigt = false;

// Der Knopf hat zwei Zustände: zuerst herunterladen, danach Ordner öffnen.
// Die Beschriftung wird hier gesetzt statt über data-i18n, damit ein
// Sprachwechsel sie nicht auf "Herunterladen" zurücksetzt.
function renderUpdateButton() {
  const btn = $('#btn-update-download');
  if (btn) btn.textContent = updateFile ? t('update.restartNow') : t('update.install');
}

// Spielt das geladene Update ein. Die App beendet sich dabei und kommt in der
// neuen Fassung zurück. Klappt es nicht, zeigen wir wenigstens die Datei.
async function applyUpdate() {
  try {
    await api.installUpdate(updateFile);
  } catch (err) {
    toast(fehlertext(err), 'error', 9000);
    api.revealFile(updateFile);
  }
}

// Prüft, ob eine neuere Version von HATS Builder vorliegt.
// silent: nur das Banner zeigen, keine Rückmeldung in den Einstellungen.
async function checkForUpdate({ silent = true } = {}) {
  const status = $('#update-status');
  if (!silent) status.textContent = t('update.checking');

  let info = null;
  try {
    // Von Hand geprüft heißt: wirklich nachschauen, nicht den Cache befragen
    info = await api.checkUpdate(!silent);
  } catch {
    info = { available: false, error: 'ipc' };
  }

  // Ein abgelehntes Token einmal deutlich melden. Gearbeitet wird ohne weiter.
  if (info && info.tokenRejected && !tokenHinweisGezeigt) {
    tokenHinweisGezeigt = true;
    toast(t('token.rejected'), 'error', 12000);
  }

  if (info && info.available) {
    // Bei einer anderen Version ist ein früher geladener Stand hinfällig
    if (!updateInfo || updateInfo.latest !== info.latest) updateFile = null;
    updateInfo = info;
    $('#update-text').textContent = t('update.available', info.latest, info.current);
    $('#btn-update-download').hidden = !info.asset;
    renderUpdateButton();
    $('#update-banner').hidden = false;
    if (!silent) status.textContent = t('update.available', info.latest, info.current);
    return;
  }
  if (!silent) status.textContent = info && info.error ? t('update.failed') : t('update.upToDate');
}

// Ein einziger Handler für beide Zustände. Früher hingen hier zwei Handler
// gleichzeitig, wodurch "Ordner öffnen" den Download erneut angestoßen hat.
async function onUpdateButton() {
  // Schon geladen: dann jetzt einspielen
  if (updateFile) {
    applyUpdate();
    return;
  }
  if (!updateInfo || !updateInfo.asset) return;

  const btn = $('#btn-update-download');
  btn.disabled = true;
  try {
    updateFile = await api.downloadUpdate(updateInfo.asset);
    $('#update-text').textContent = t('update.ready', updateInfo.asset.name);
    renderUpdateButton();
    // Direkt anbieten, den Neustart aber dem Nutzer überlassen
    if (confirm(t('update.readyRestart', updateInfo.latest))) applyUpdate();
  } catch (err) {
    toast(fehlertext(err), 'error', 9000);
  } finally {
    btn.disabled = false;
  }
}

// ── Einstellungen-Fenster ────────────────────────────────────────────────────
// Zeigt an, wie viel Platz die heruntergeladenen Dateien belegen.
async function renderCacheSize() {
  const feld = $('#cache-size');
  if (!feld) return;
  try {
    const info = await api.cacheInfo();
    feld.textContent = info && info.bytes ? t('cache.size', fmtBytes(info.bytes)) : t('cache.empty');
  } catch {
    feld.textContent = '';
  }
}

function renderLangButtons() {
  const host = $('#lang-toggle');
  host.textContent = '';
  for (const lang of LANGS) {
    const btn = el('button', 'lang-opt', lang.label);
    btn.dataset.lang = lang.code;
    btn.classList.toggle('active', lang.code === state.lang);
    btn.addEventListener('click', () => setLanguage(lang.code));
    host.appendChild(btn);
  }
}

// Schließen über Kreuz, Klick auf den Hintergrund und Escape. Gilt für jedes
// Fenster, damit sich alle gleich anfühlen.
function initModal(modalId, closeBtnId) {
  const modal = $(modalId);
  const close = () => {
    modal.hidden = true;
  };
  $(closeBtnId).addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) close();
  });
}

function initSettingsModal() {
  renderLangButtons();
  initModal('#settings-modal', '#btn-settings-close');
  initModal('#notes-modal', '#btn-notes-close');
  $('#btn-settings').addEventListener('click', () => {
    $('#settings-modal').hidden = false;
    // Beim Öffnen frisch nachsehen, der Wert ändert sich mit jedem Build
    renderCacheSize();
  });
  $('#btn-clear-cache').addEventListener('click', async () => {
    const btn = $('#btn-clear-cache');
    btn.disabled = true;
    try {
      const weg = await api.clearCache();
      toast(t('cache.cleared', fmtBytes(weg && weg.bytes)), 'success', 4000);
    } catch (err) {
      toast(fehlertext(err), 'error', 9000);
    } finally {
      btn.disabled = false;
      renderCacheSize();
    }
  });
  $('#btn-notes-open').addEventListener('click', () => {
    if (notesRepoUrl) api.openExternal(notesRepoUrl);
  });
}

// ── Initialisierung ─────────────────────────────────────────────────────────
async function main() {
  const data = await api.init();
  state.components = data.components;
  state.categories = data.categories;
  state.entryOrder = data.entryOrder;
  state.entryHints = data.entryHints;
  state.settings = data.settings;
  state.appVersion = data.version;
  state.lang = isLang(data.settings.language) ? data.settings.language : LANGS[0].code;

  applyI18n();
  initNav();
  initSettingsModal();
  renderComponents();
  renderHekate();
  renderBuildSummary();

  api.onProgress(handleProgress);

  $('#btn-check-updates').addEventListener('click', () => { checkReleases(true); checkHos(true); });

  const tokenInput = $('#github-token');
  tokenInput.value = state.settings.githubToken || '';
  $('#btn-save-token').addEventListener('click', async () => {
    state.settings.githubToken = tokenInput.value.trim();
    // Bei einem neuen Token darf der Hinweis wieder kommen, sonst bliebe ein
    // zweites kaputtes Token unbemerkt.
    tokenHinweisGezeigt = false;
    // Scheitert das Speichern, darf der Knopf nicht wortlos nichts tun.
    try {
      await api.saveSettings(state.settings);
    } catch (err) {
      toast(fehlertext(err), 'error', 9000);
      return;
    }
    toast(state.settings.githubToken ? t('token.saved') : t('token.removed'), 'success');
    checkReleases(true);
    checkHos(true);
  });
  $('#btn-token-help').addEventListener('click', () =>
    api.openExternal('https://github.com/settings/personal-access-tokens/new')
  );
  // Ohne Wrapper käme das Klick-Event als "drive" an
  $('#btn-build').addEventListener('click', () => build());
  $('#btn-refresh-drives').addEventListener('click', refreshDrives);
  $('#btn-open-output').addEventListener('click', () => api.openPath(state.settings.outputDir));
  $('#btn-choose-output').addEventListener('click', async () => {
    const dir = await api.chooseOutputDir();
    if (dir) {
      state.settings.outputDir = dir;
      state.settings.outputDirCustom = true;
      saveSettings();
      renderBuildSummary();
    }
  });

  $('#btn-update-download').addEventListener('click', onUpdateButton);
  $('#btn-update-notes').addEventListener('click', () => {
    if (updateInfo && updateInfo.url) api.openExternal(updateInfo.url);
  });
  $('#btn-update-later').addEventListener('click', () => {
    $('#update-banner').hidden = true;
  });
  $('#btn-check-update').addEventListener('click', () => checkForUpdate({ silent: false }));

  $('#comp-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderComponents();
  });

  $('#btn-build-cancel').addEventListener('click', () => {
    buildCancelled = true;
    const b = $('#btn-build-cancel');
    b.disabled = true;
    b.textContent = t('action.cancelling');
    api.cancelBuild();
  });

  $('#btn-sd-cancel').addEventListener('click', () => {
    copyCancelled = true;
    const b = $('#btn-sd-cancel');
    b.disabled = true;
    b.textContent = t('action.cancelling');
    api.cancelCopy();
  });

  $('#btn-reset-settings').addEventListener('click', async () => {
    if (!confirm(t('reset.confirm'))) return;
    let merged;
    try {
      merged = await api.resetSettings();
    } catch (err) {
      toast(fehlertext(err), 'error', 9000);
      return;
    }
    // Sprache und Token bleiben, deshalb den Rest gezielt übernehmen
    state.settings.selected = merged.selected;
    state.settings.hekate = merged.hekate;
    state.settings.outputDir = merged.outputDir;
    state.settings.outputDirCustom = merged.outputDirCustom;
    renderComponents();
    renderHekate();
    renderBuildSummary();
    toast(t('reset.done'), 'success');
  });

  // Beim Start automatisch die aktuellen Versionen laden (aus Cache oder GitHub)
  checkReleases(false);
  checkHos(false);
  // ... und still nachsehen, ob es eine neuere HATS-Builder-Version gibt
  checkForUpdate();

  // Zustand nur im Testlauf nach außen geben, nicht in der Release-Version
  if (data.testMode) {
    window.__APP_STATE__ = state;
    window.__FEHLERTEXT__ = fehlertext;
    window.__render_drives__ = renderDrives;
    window.__copy_to_drive__ = copyToDrive;
  }
  window.__APP_READY__ = true;
}

main().catch((err) => {
  console.error(err);
  toast(t('init.failed', fehlertext(err)), 'error', 15000);
});
