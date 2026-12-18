'use strict';

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { COMPONENTS } = require('./components');
const github = require('./github');
const { generateIni, normalize } = require('./hekate');
const { NINTENDO_BLOCK } = require('./hosts');
const { mt } = require('./messages');
const { schreibeInDatei } = require('./stream');

// Marker-Datei: kennzeichnet einen von uns erstellten Pack-Ordner.
// Nur Ordner mit dieser Datei (oder leere Ordner) werden beim Neu-Bauen geleert.
const MARKER = 'hats-pack.json';

let cacheDir = null;

function init(userDataDir) {
  cacheDir = path.join(userDataDir, 'download-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
}

// Wirft, sobald der Nutzer abgebrochen hat. An jeder Stelle aufrufen, an der
// eine längere Schleife weiterlaufen würde.
function throwIfAborted(signal) {
  if (signal && signal.aborted) throw new Error(mt('err.cancelled'));
}

// Ein Netzaussetzer soll nicht einen Build mit über 30 Dateien kippen.
const DOWNLOAD_VERSUCHE = 3;

// Wartet, lässt sich aber vom Abbruch des Nutzers sofort unterbrechen. Ein
// nacktes setTimeout würde die Pause erst auslaufen lassen.
function schlaf(ms, signal) {
  return new Promise((resolve, reject) => {
    const fertig = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abbruch);
      resolve();
    };
    const abbruch = () => {
      clearTimeout(timer);
      reject(new Error(mt('err.cancelled')));
    };
    const timer = setTimeout(fertig, ms);
    if (signal) signal.addEventListener('abort', abbruch, { once: true });
  });
}

// Von jeder Komponente bleibt nur die zuletzt geladene Fassung liegen. Sonst
// wüchse der Zwischenspeicher mit jedem Update weiter: Bei über 30 Komponenten
// und mehreren hundert Megabyte pro Durchgang sind das schnell Gigabytes, die
// niemand je wieder braucht.
function pruneAlteVersionen(componentId, behalten) {
  const basis = path.join(cacheDir, componentId);
  let eintraege;
  try {
    eintraege = fs.readdirSync(basis, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of eintraege) {
    if (!e.isDirectory() || e.name === behalten) continue;
    try {
      fs.rmSync(path.join(basis, e.name), { recursive: true, force: true });
    } catch {
      /* Aufräumen ist Kür, ein Fehler darf den Build nicht kippen */
    }
  }
}

// Ein einzelner Ladeversuch. Schreibt in die .part-Datei, meldet Fortschritt.
async function ladeEinmal(component, asset, tmp, emit, signal) {
  const res = await fetch(asset.url, { headers: { 'User-Agent': 'HATS-Builder' }, signal });
  if (!res.ok || !res.body) {
    const err = new Error(mt('err.downloadFailed', asset.name, res.status));
    // Ein klares Nein vom Server (404, 403 …) wird durch Wiederholen nicht
    // besser. Nur Aussetzer und Serverfehler sind einen zweiten Versuch wert.
    err.dauerhaft = res.status >= 400 && res.status < 500;
    throw err;
  }

  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  let done = 0;
  let lastEmit = 0;

  await schreibeInDatei(res.body, tmp, (laenge) => {
    done += laenge;
    const now = Date.now();
    if (now - lastEmit > 100) {
      lastEmit = now;
      emit({ type: 'asset-progress', component: component.id, asset: asset.name, done, total });
    }
  });
}

async function downloadAsset(component, release, asset, emit, signal) {
  // Ein Release ohne Tag darf den Download nicht kippen, der Ordnername ist nur
  // zur Unterscheidung da.
  const tagOrdner = String(release.tag || 'ohne-tag').replace(/[^\w.-]/g, '_') || 'ohne-tag';
  const dir = path.join(cacheDir, component.id, tagOrdner);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, asset.name);

  // Bereits im Cache → nicht erneut laden. Bei bekannter Größe (Releases) muss
  // sie exakt stimmen; bei unbekannter Größe (Branch-Archive, size 0) genügt
  // eine vorhandene, nicht-leere Datei – der Cache-Ordner ist ohnehin nach der
  // Commit-SHA benannt, ändert sich der Branch also, ändert sich der Pfad.
  try {
    const st = fs.statSync(dest);
    if (asset.size ? st.size === asset.size : st.size > 0) {
      emit({ type: 'log', text: mt('log.cached', asset.name) });
      pruneAlteVersionen(component.id, tagOrdner);
      return dest;
    }
  } catch {
    /* nicht vorhanden → laden */
  }

  const tmp = `${dest}.part`;
  let letzterFehler = null;
  for (let versuch = 1; versuch <= DOWNLOAD_VERSUCHE; versuch++) {
    throwIfAborted(signal);
    try {
      await ladeEinmal(component, asset, tmp, emit, signal);
      fs.renameSync(tmp, dest);
      pruneAlteVersionen(component.id, tagOrdner);
      return dest;
    } catch (err) {
      // Das Aufräumen darf den eigentlichen Fehler nicht verdecken. Sonst sähe
      // der Nutzer eine Meldung über die .part-Datei statt über den Grund.
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* bleibt liegen, der nächste Versuch überschreibt sie */
      }
      // Abbruch des Nutzers und klare Absagen des Servers nicht wiederholen
      if ((signal && signal.aborted) || err.dauerhaft) throw err;
      letzterFehler = err;
      if (versuch < DOWNLOAD_VERSUCHE) {
        emit({ type: 'log', text: mt('log.retry', asset.name, versuch + 1, DOWNLOAD_VERSUCHE) });
        await schlaf(600 * versuch, signal);
      }
    }
  }
  throw letzterFehler;
}

// Größe des Zwischenspeichers, für die Anzeige in den Einstellungen.
function cacheInfo() {
  let bytes = 0;
  const walk = (d) => {
    let eintraege;
    try {
      eintraege = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of eintraege) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          bytes += fs.statSync(p).size;
        } catch {
          /* gerade gelöscht */
        }
      }
    }
  };
  if (cacheDir) walk(cacheDir);
  return { bytes };
}

// Leert den Zwischenspeicher. Die Dateien werden beim nächsten Bauen wieder
// geladen, verloren geht dabei nichts.
function clearCache() {
  if (!cacheDir) return { bytes: 0 };
  const vorher = cacheInfo().bytes;
  try {
    for (const e of fs.readdirSync(cacheDir)) {
      fs.rmSync(path.join(cacheDir, e), { recursive: true, force: true });
    }
  } catch {
    /* Reste bleiben liegen, beim nächsten Mal klappt es */
  }
  return { bytes: vorher - cacheInfo().bytes };
}

// Verhindert Zip-Slip: der Zielpfad muss innerhalb von base bleiben.
function safeJoin(base, ...parts) {
  const target = path.resolve(base, ...parts);
  const root = path.resolve(base);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(mt('err.zipSlip'));
  }
  return target;
}

// Wendet eine Asset-Regel an und trägt jede geschriebene Datei (relativ zu
// outputDir) in "written" ein, damit spätere Builds gezielt nur unsere Dateien
// wieder entfernen können. Der Aufrufer gibt seine Sammelliste mit, denn bricht
// das Entpacken mittendrin ab, müssen die bis dahin geschriebenen Dateien
// trotzdem im Marker landen. Sonst blieben sie für immer als Reste liegen.
function applyAsset(rule, filePath, outputDir, written = []) {
  const vorher = written.length;
  if (rule.action === 'extract') {
    const zip = new AdmZip(filePath);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      let rel = entry.entryName;
      if (rule.stripPrefix) {
        // Führenden Ordner im ZIP abschneiden (z. B. "SdOut/" oder "<repo>-master/")
        if (!rel.startsWith(rule.stripPrefix)) continue;
        rel = rel.slice(rule.stripPrefix.length);
      }
      if (!rel) continue;
      const outPath = safeJoin(outputDir, rule.target, rel);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, entry.getData());
      written.push(path.relative(outputDir, outPath));
    }
    if (rule.stripPrefix && written.length === vorher) {
      throw new Error(mt('err.stripMissing', rule.stripPrefix));
    }
  } else {
    const target = safeJoin(outputDir, rule.target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(filePath, target);
    written.push(path.relative(outputDir, target));
  }
  return written;
}

// Entfernt (bottom-up) leere Ordner innerhalb von root, aber niemals root selbst.
function pruneEmptyDirs(root) {
  const walk = (dir) => {
    // Auch das Lesen kann scheitern, etwa wenn ein Virenscanner den Ordner
    // kurz sperrt. Aufräumen ist Kür, ein Fehler darf den Build nicht kippen.
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      walk(sub);
      try {
        if (fs.readdirSync(sub).length === 0) fs.rmdirSync(sub);
      } catch {
        /* nicht leer / nicht löschbar → stehen lassen */
      }
    }
  };
  walk(root);
}

// Liefert die Dateien zurück, die sich nicht löschen ließen. Der Aufrufer
// schleppt sie im neuen Marker weiter mit, damit sie beim nächsten Versuch
// erneut drankommen statt als unsichtbarer Rest liegen zu bleiben.
function preparePackDir(outputDir) {
  const uebrig = [];
  if (fs.existsSync(outputDir)) {
    const entries = fs.readdirSync(outputDir);
    if (entries.length > 0) {
      const info = readPackInfo(outputDir);
      // Ein beschädigter Marker (abgebrochener Schreibvorgang, von Hand
      // verändert) darf den eigenen Pack-Ordner nicht unbrauchbar machen.
      // Liegt die Datei da, ist der Ordner unserer, auch wenn sie sich nicht
      // mehr lesen lässt. Dann wird eben nichts gezielt gelöscht, sondern nur
      // überschrieben, statt den Nutzer auszusperren.
      if (!info && !entries.includes(MARKER)) {
        throw new Error(mt('err.folderNotEmpty', outputDir));
      }
      if (info && Array.isArray(info.files)) {
        // Nur die von uns zuletzt geschriebenen Dateien entfernen – vom Nutzer
        // hinzugefügte Dateien im selben Ordner bleiben unangetastet.
        for (const rel of info.files) {
          // Die Liste steht in einer Datei im Zielordner und kann verändert,
          // beschädigt oder aus fremder Hand kopiert sein. Ein Eintrag wie
          // "../wichtig.txt" würde sonst außerhalb des Ordners löschen.
          let p;
          try {
            p = safeJoin(outputDir, rel);
          } catch {
            continue;
          }
          if (p === path.resolve(outputDir)) continue;
          try {
            if (fs.statSync(p).isFile()) fs.rmSync(p, { force: true });
          } catch {
            /* bereits weg → egal */
          }
          if (fs.existsSync(p)) uebrig.push(rel);
        }
        pruneEmptyDirs(outputDir);
        // Der Marker geht bewusst zuletzt. Scheitert vorher etwas, bleibt er
        // mit seiner Dateiliste liegen und der nächste Versuch räumt weiter
        // auf, statt den Ordner für fremd zu halten.
        fs.rmSync(path.join(outputDir, MARKER), { force: true });
      }
      // Alter Marker ohne Dateiliste: nichts löschen, neue Dateien überschreiben.
    }
  }
  fs.mkdirSync(outputDir, { recursive: true });
  return uebrig;
}

function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else {
        files += 1;
        bytes += fs.statSync(p).size;
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

// true, wenn für mindestens eine Regel der Komponente keine passende Datei im
// Release liegt. Wird vor dem Bauen und schon bei der Versionsabfrage geprüft.
function fehltAsset(comp, release) {
  const vorhanden = (release && release.assets) || [];
  return comp.assets.some((rule) => !vorhanden.some((a) => rule.match.test(a.name)));
}

// Löst Abhängigkeiten transitiv auf: Pflicht-Komponenten kommen immer dazu,
// und jede requires-Kette wird vollständig mit eingeschlossen. So kann auch
// eine unvollständige (z. B. alte gespeicherte) Auswahl kein kaputtes Pack
// erzeugen.
function expandSelection(selectedIds) {
  const byId = new Map(COMPONENTS.map((c) => [c.id, c]));
  // Eine beschädigte oder von Hand verbogene settings.json kann hier alles
  // liefern. Was keine Liste ist, wird als leere Auswahl behandelt, dann baut
  // die App wenigstens das Pflichtprogramm statt abzustürzen.
  const roh = Array.isArray(selectedIds) ? selectedIds : [];
  const set = new Set(roh.filter((id) => byId.has(id)));
  for (const c of COMPONENTS) if (c.required) set.add(c.id);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...set]) {
      for (const dep of byId.get(id).requires || []) {
        if (!set.has(dep)) {
          set.add(dep);
          grew = true;
        }
      }
    }
  }
  return set;
}

// Baut das komplette SD-Pack in outputDir.
// emit(event) schickt Fortschritt an den Renderer.
async function buildPack({ outputDir, selectedIds, hekateConfig, signal }, emit) {
  const ids = expandSelection(selectedIds);
  // Registry-Reihenfolge beibehalten – sie bestimmt, wer wen überschreibt
  const selected = COMPONENTS.filter((c) => ids.has(c.id));

  emit({ type: 'log', text: mt('log.checkVersions', selected.length) });
  const releases = {};
  for (const comp of selected) {
    throwIfAborted(signal);
    try {
      releases[comp.id] = await github.fetchLatest(comp);
    } catch (err) {
      // Die Meldung aus github.js kennt nur das Repo, nicht die Komponente.
      // Ohne den Namen stünde bei über 30 Komponenten nur "GitHub stellt dieses
      // Repository nicht bereit" da, und niemand wüsste, was abzuwählen ist.
      // So geschehen mit Picofly nach der Sperre. Status und Flags bleiben
      // erhalten, nur der Text bekommt den Namen vorangestellt.
      err.message = mt('err.lookupFailed', comp.name, err.message);
      throw err;
    }
  }

  // Erst prüfen, ob jedes Release noch zu seinen Regeln passt, und zwar bevor
  // der Zielordner angefasst wird. Sonst räumt der Build ein funktionierendes
  // Pack ab und scheitert dann mittendrin an einer Komponente, deren Entwickler
  // das Release umgebaut hat. Genau so ist es mit sys-patch passiert.
  const unpassend = selected.filter((comp) => fehltAsset(comp, releases[comp.id]));
  if (unpassend.length) {
    throw new Error(mt('err.assetsMissing', unpassend.map((c) => c.name).join(', ')));
  }

  emit({ type: 'log', text: mt('log.prepareDir', outputDir) });
  // Nicht löschbare Reste des letzten Builds weiter mitführen
  const uebrigeReste = preparePackDir(outputDir);

  const totalSteps = selected.length + 1; // +1 für Konfiguration/Abschluss
  let step = 0;

  const builtComponents = [];
  const writtenFiles = [...uebrigeReste]; // alle von uns geschriebenen Dateien (relativ zu outputDir)

  // Der Marker wird auch bei Abbruch oder Fehler geschrieben. Sonst läge ein
  // halb gefüllter Ordner ohne Marker da und der nächste Build würde ihn für
  // fremd halten und sich weigern.
  const writeMarker = (complete) => {
    try {
      fs.writeFileSync(
        path.join(outputDir, MARKER),
        JSON.stringify(
          {
            builtWith: 'HATS Builder',
            builtAt: new Date().toISOString(),
            complete,
            components: builtComponents,
            // Liste aller geschriebenen Dateien, für gezieltes Aufräumen beim Neu-Bauen
            files: [...new Set(writtenFiles)],
          },
          null,
          2
        )
      );
    } catch {
      /* wenn selbst das scheitert, ist der ursprüngliche Fehler wichtiger */
    }
  };

  try {
    for (const comp of selected) {
      throwIfAborted(signal);
      const release = releases[comp.id];
      step += 1;
      emit({
        type: 'step',
        component: comp.id,
        name: comp.name,
        version: release.tag,
        step,
        totalSteps,
      });

      for (const rule of comp.assets) {
        const asset = release.assets.find((a) => rule.match.test(a.name));
        if (!asset) {
          throw new Error(mt('err.noAsset', comp.name, String(rule.match)));
        }
        const filePath = await downloadAsset(comp, release, asset, emit, signal);
        emit({
          type: 'log',
          text: mt(rule.action === 'extract' ? 'log.extracting' : 'log.copying', comp.name, asset.name),
        });
        applyAsset(rule, filePath, outputDir, writtenFiles);
      }

      for (const pattern of comp.cleanupRoot || []) {
        for (const entry of fs.readdirSync(outputDir)) {
          if (pattern.test(entry)) fs.rmSync(path.join(outputDir, entry), { force: true });
        }
      }

      builtComponents.push({
        id: comp.id,
        name: comp.name,
        version: release.tag,
        stale: !!release.stale,
      });
    }

    throwIfAborted(signal);

    // Hekate-Boot-Menü-Konfiguration schreiben
    step += 1;
    emit({ type: 'step', component: null, name: mt('step.hekate'), version: '', step, totalSteps });
    const hk = normalize(hekateConfig);
    const bootloaderDir = path.join(outputDir, 'bootloader');
    fs.mkdirSync(bootloaderDir, { recursive: true });
    fs.writeFileSync(path.join(bootloaderDir, 'hekate_ipl.ini'), generateIni(hk));
    writtenFiles.push(path.join('bootloader', 'hekate_ipl.ini'));
    emit({ type: 'log', text: mt('log.iniWritten') });

    // Nintendo-Server blocken (Atmosphère DNS-MITM, 90DNS-Liste)
    const hostsDir = path.join(outputDir, 'atmosphere', 'hosts');
    const writeHost = (file) => {
      fs.mkdirSync(hostsDir, { recursive: true });
      fs.writeFileSync(path.join(hostsDir, file), NINTENDO_BLOCK);
      writtenFiles.push(path.join('atmosphere', 'hosts', file));
      emit({ type: 'log', text: mt('log.hostsWritten', file) });
    };
    if (hk.blockNintendoEmu) writeHost('emummc.txt');
    if (hk.blockNintendoSys) writeHost('sysmmc.txt');

    // Hotfix-Ordner, die Homebrew erwartet
    fs.mkdirSync(path.join(outputDir, 'switch'), { recursive: true });
  } catch (err) {
    writeMarker(false);
    throw err;
  }

  // Der Marker kommt vor der Statistik. Andersherum würde ein Lesefehler beim
  // Zählen (gesperrter Ordner, Virenscanner) den Marker verhindern, und der
  // fertige Ordner gälte beim nächsten Build als fremd und wäre blockiert.
  writeMarker(true);

  // Die Zahlen sind reine Anzeige, das Pack ist auch ohne sie fertig.
  let stats = { files: 0, bytes: 0 };
  try {
    stats = dirStats(outputDir);
  } catch {
    /* Zielordner gerade nicht lesbar */
  }

  return { outputDir, components: builtComponents, files: stats.files, bytes: stats.bytes };
}

function readPackInfo(dir) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8'));
    // Gültiges JSON ist noch kein gültiger Marker. Eine Zahl, ein Text oder
    // eine Liste würden weiter unten stillschweigend als Objekt behandelt.
    return info && typeof info === 'object' && !Array.isArray(info) ? info : null;
  } catch {
    return null;
  }
}

module.exports = {
  init,
  buildPack,
  cacheInfo,
  clearCache,
  downloadAsset,
  fehltAsset,
  expandSelection,
  applyAsset,
  preparePackDir,
  safeJoin,
  readPackInfo,
  MARKER,
};
