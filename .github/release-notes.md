## Deutsch

**Das Update der portablen Fassung funktioniert jetzt wirklich.** Bisher endete es mit „Das Update konnte nicht gestartet werden“, weil Windows den Helfer sofort wieder beendet hat, der die EXE austauscht. **Wichtig:** Der Fehler steckt in deiner jetzigen Fassung. Nutzt du die portable EXE, lade diese Version bitte einmal von Hand herunter und ersetze die alte Datei. Danach laufen Updates von selbst. Die Setup-Fassung ist nicht betroffen.

**Kein Absturz mehr, wenn PowerShell gesperrt ist.** Lässt sich der Update-Helfer nicht starten, bleibt die App offen und zeigt eine verständliche Meldung.

**Beim Bauen siehst du jetzt, welche Komponente nicht abrufbar ist.** Ist das Repo einer einzelnen Komponente gesperrt oder gelöscht, brach das Erstellen bisher mit einer Meldung wie „GitHub stellt dieses Repository aus rechtlichen Gründen derzeit nicht bereit“ ab, ohne zu sagen, um welche Komponente es geht. Bei über 30 Komponenten war das ein Ratespiel. Jetzt steht der Name in der Meldung, und du weißt sofort, was du abwählen musst. Dein vorhandenes Pack bleibt dabei wie bisher unangetastet.

**Die Picofly Toolbox ist nicht mehr dabei.** GitHub hat das Repo Ansem-SoD/Picofly im November nach einer DMCA-Meldung gesperrt, die Datei lässt sich dort also nicht mehr laden. Hattest du sie ausgewählt, musst du nichts tun: Dein Pack baut ab jetzt einfach ohne sie.

## English

**Updating the portable version now really works.** It used to end with a message that the update could not be started, because Windows immediately closed the helper that swaps the EXE. **Important:** the bug is in the version you have now. If you use the portable EXE, please download this version by hand once and replace the old file. After that, updates run on their own. The Setup version is not affected.

**No more crash when PowerShell is blocked.** If the update helper cannot start, the app stays open and shows a clear message.

**When building, you now see which component cannot be fetched.** If the repo of a single component was blocked or deleted, building used to stop with a message like "GitHub is currently withholding this repository for legal reasons" without saying which component it was about. With more than 30 components that was a guessing game. Now the name is in the message, and you know right away what to deselect. Your existing pack stays untouched as before.

**The Picofly Toolbox is no longer included.** GitHub blocked the repo Ansem-SoD/Picofly in November after a DMCA notice, so the file can no longer be downloaded there. If you had it selected, you do not need to do anything: your pack now simply builds without it.

---

**Portable** braucht keine Installation, einfach starten. **Setup** installiert die App. / **Portable** needs no installation, just run it. **Setup** installs the app.
