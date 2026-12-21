'use strict';

// Prüft, ob es eine neuere Version von HATS Builder selbst gibt, und lädt sie
// auf Wunsch herunter. Die Release-Abfrage läuft über github.js, profitiert
// also von Cache, ETag und einem eventuell hinterlegten Token.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const github = require('./github');
const { mt } = require('./messages');
const { schreibeInDatei } = require('./stream');

// Repo, aus dem die App ihre eigenen Updates bezieht.
const REPO = 'Mitoxe113/HATS-Builder';

// Der Versionsvergleich steckt in version.js, weil ihn auch die
// Firmware-Prüfung braucht. Hier weiterhin mit exportiert, damit die
// bestehenden Aufrufer nichts merken.
const { parseVersion, isNewer } = require('./version');

// Passende Datei zur laufenden Installation: portable oder Installer.
function pickAsset(assets, portable) {
  const passend = portable ? /portable\.exe$/i : /setup\.exe$/i;
  const andere = portable ? /setup\.exe$/i : /portable\.exe$/i;
  return (
    assets.find((a) => passend.test(a.name)) ||
    // Notfalls irgendeine EXE, aber niemals die der anderen Bauart. Ein
    // Installer, der über die portable EXE kopiert wird, macht sie unbrauchbar.
    assets.find((a) => /\.exe$/i.test(a.name) && !andere.test(a.name)) ||
    null
  );
}

// force: bei der Prüfung von Hand nicht den Cache nehmen, sondern wirklich
// nachschauen. Sonst behauptet die App bis zu 15 Minuten lang, alles sei aktuell.
async function check(currentVersion, portable, { force = false } = {}) {
  const release = await github.fetchLatestRelease(REPO, { force });
  const latest = String(release.tag || '').replace(/^v/i, '');
  const asset = pickAsset(release.assets || [], portable);
  return {
    available: Boolean(latest) && isNewer(latest, currentVersion),
    latest,
    current: currentVersion,
    url: release.htmlUrl,
    asset: asset ? { name: asset.name, url: asset.url, size: asset.size } : null,
  };
}

// Die geladene Datei ist eine EXE, die der Nutzer danach ausführt. Deshalb wird
// hier abgesichert, dass die Adresse wirklich von GitHub stammt.
const GITHUB_URL = /^https:\/\/([a-z0-9-]+\.)*(github\.com|githubusercontent\.com)\//i;

// Lädt die Update-Datei nach targetDir und meldet den Fortschritt.
async function download(asset, targetDir, emit) {
  if (!asset || !GITHUB_URL.test(String(asset.url || ''))) {
    throw new Error(mt('err.badUpdateUrl'));
  }
  fs.mkdirSync(targetDir, { recursive: true });
  const dest = path.join(targetDir, path.basename(asset.name));
  const tmp = `${dest}.part`;

  const res = await fetch(asset.url, { headers: { 'User-Agent': 'HATS-Builder' } });
  if (!res.ok || !res.body) {
    throw new Error(mt('err.downloadFailed', asset.name, res.status));
  }

  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  let done = 0;
  let lastEmit = 0;

  try {
    await schreibeInDatei(res.body, tmp, (laenge) => {
      done += laenge;
      const now = Date.now();
      if (now - lastEmit > 150) {
        lastEmit = now;
        emit({ type: 'update-progress', done, total });
      }
    });
    fs.rmSync(dest, { force: true });
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* Aufräumen ist Kür, der eigentliche Fehler zählt */
    }
    throw err;
  }

  emit({ type: 'update-progress', done: total || done, total: total || done });
  return dest;
}

// Die portable Fassung setzt diese Variable auf ihre eigene EXE.
function portableExe() {
  return process.env.PORTABLE_EXECUTABLE_FILE || '';
}

// Einfache Anführungszeichen für PowerShell verdoppeln
function psQuote(s) {
  return String(s).replace(/'/g, "''");
}

// Installierte Fassung: Der Installer läuft und ersetzt die App selbst,
// danach startet er sie wieder. Wir müssen nur aus dem Weg gehen.
async function installSetup(datei, app) {
  let fehler = null;
  const kind = spawn(datei, [], { detached: true, stdio: 'ignore' });
  kind.on('error', (e) => {
    fehler = e;
  });
  kind.unref();
  // Kurz abwarten, ob der Start überhaupt geklappt hat
  await new Promise((r) => setTimeout(r, 800));
  if (fehler) throw new Error(mt('err.updateStartFailed'));
  setTimeout(() => app.quit(), 300);
}

// Portable Fassung: Eine laufende EXE kann sich unter Windows nicht selbst
// überschreiben. Deshalb übernimmt ein kleines Skript: Es wartet, bis wir
// beendet sind, tauscht die Datei, startet die neue und räumt sich selbst weg.
function buildPortableScript(datei, ziel, pid, marker) {
  // Das Skript beginnt mit einer UTF-8-Kennung (BOM). Windows PowerShell 5.1
  // liest eine .ps1 ohne diese Kennung in der alten ANSI-Codepage. Dann wird
  // aus "Jürgen" im Pfad "JÃ¼rgen", und weil os.tmpdir() den Benutzernamen
  // enthält, fände das Skript weder Marker noch EXE. Das Update scheiterte
  // bei jedem, dessen Benutzername einen Umlaut hat.
  return '\uFEFF' + [
    '$ErrorActionPreference = "SilentlyContinue"',
    // Erste Amtshandlung: melden, dass wir laufen. Erst wenn die App das
    // sieht, beendet sie sich. Sonst stünde der Nutzer ohne App und ohne
    // Update da.
    `Set-Content -LiteralPath '${psQuote(marker)}' -Value 'los' -Force`,
    `try { Wait-Process -Id ${pid} -Timeout 120 } catch {}`,
    'Start-Sleep -Milliseconds 700',
    `$neu = '${psQuote(datei)}'`,
    `$alt = '${psQuote(ziel)}'`,
    '$kopiert = $false',
    // Mehrere Versuche, falls Windows die Datei noch kurz festhält
    'for ($i = 0; $i -lt 40; $i++) {',
    '  try { Copy-Item -LiteralPath $neu -Destination $alt -Force -ErrorAction Stop; $kopiert = $true; break }',
    '  catch { Start-Sleep -Milliseconds 500 }',
    '}',
    // Die geladene Datei darf erst weg, wenn das Kopieren geklappt hat. Sonst
    // stünde der Nutzer ohne alte und ohne neue Fassung da. Klappt es nicht,
    // startet stattdessen die geladene Datei selbst, dann läuft wenigstens die
    // neue Version.
    'if ($kopiert) { Start-Process -FilePath $alt; Remove-Item -LiteralPath $neu -Force }',
    'else { Start-Process -FilePath $neu }',
    `Remove-Item -LiteralPath '${psQuote(marker)}' -Force`,
    'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force',
    '',
  ].join('\r\n');
}

// Wartet kurz darauf, dass die Datei auftaucht. aufgeben() erlaubt, früher
// aufzuhören, wenn schon feststeht, dass sie nie kommen wird.
function warteAufDatei(datei, msMax, aufgeben = () => false) {
  return new Promise((resolve) => {
    const bis = Date.now() + msMax;
    const schauen = () => {
      if (fs.existsSync(datei)) return resolve(true);
      if (aufgeben() || Date.now() > bis) return resolve(false);
      setTimeout(schauen, 100);
    };
    schauen();
  });
}

async function installPortable(datei, app) {
  const ziel = portableExe();
  if (!ziel) throw new Error(mt('err.updateNoTarget'));

  const stempel = Date.now();
  const skript = path.join(os.tmpdir(), `hats-update-${stempel}.ps1`);
  const marker = path.join(os.tmpdir(), `hats-update-${stempel}.laeuft`);
  fs.rmSync(marker, { force: true });
  fs.writeFileSync(skript, buildPortableScript(datei, ziel, process.pid, marker), 'utf8');

  // Lässt sich PowerShell gar nicht starten (fehlt, per Richtlinie gesperrt),
  // meldet spawn das als 'error'-Ereignis. Ohne Zuhörer reißt so ein Ereignis
  // den ganzen Hauptprozess um, und die Meldung unten käme nie an. Mit Zuhörer
  // wissen wir außerdem sofort Bescheid und müssen nicht die volle Zeit warten.
  //
  // Hier darf kein detached: true stehen: Windows PowerShell bekommt dann keine
  // Konsole und beendet sich sofort mit Code 0, ohne das Skript auszuführen.
  // Ohne detached beendet Windows den Kindprozess aber zusammen mit der App.
  // Deshalb startet eine erste PowerShell den eigentlichen Helfer über
  // Start-Process. Der hängt dann nicht mehr an uns und überlebt das Beenden.
  const helferArgs = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${skript}"`;
  let startFehler = false;
  const kind = spawn(
    'powershell.exe',
    [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      `try { Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '${psQuote(helferArgs)}' -ErrorAction Stop } catch { exit 1 }`,
    ],
    { windowsHide: true, stdio: 'ignore' }
  );
  kind.on('error', () => {
    startFehler = true;
  });
  kind.on('exit', (code) => {
    if (code !== 0) startFehler = true;
  });
  kind.unref();

  // Erst beenden, wenn der Helfer sich gemeldet hat. Läuft er nicht an, bleibt
  // die App offen und der Nutzer bekommt eine Fehlermeldung statt ins Leere zu
  // greifen.
  if (!(await warteAufDatei(marker, 15000, () => startFehler))) {
    fs.rmSync(skript, { force: true });
    throw new Error(mt('err.updateStartFailed'));
  }
  setTimeout(() => app.quit(), 300);
}

// Spielt die geladene Datei ein und startet die App neu.
async function install(datei, app) {
  if (!datei || !fs.existsSync(datei)) throw new Error(mt('err.updateMissing'));
  if (portableExe()) return installPortable(datei, app);
  return installSetup(datei, app);
}

module.exports = {
  REPO,
  check,
  download,
  install,
  buildPortableScript,
  isNewer,
  parseVersion,
  pickAsset,
  portableExe,
};
