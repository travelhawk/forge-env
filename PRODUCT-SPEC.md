# forge-env — Product Specification

- **Version:** 1.0 · **Datum:** 2026-12-06
- **Ziel-Releases:** forge-env 1.0 (lokale CLI), danach forge-env 2.0 (Team-Server)
- **Status:** Approved for implementation (Umfang am 2026-12-06 vom Product Owner freigegeben; Review-Korrekturen ohne Umfangsänderung eingearbeitet)
- **Ausgangslage:** privates Tool `envault` (Node-CLI, nur Windows, DPAPI), Commit `e444b6b`

## Product goal and users

**Problem:** Entwickler arbeiten heute mit KI-Coding-Agenten. Secrets aus `.env`-Dateien geraten dabei leicht in den Kontext des Agenten, in Logs oder Transcripts. Von dort können sie abfließen. Gleichzeitig pflegt man dieselben Keys in vielen Projekten mehrfach. Im Team werden Secrets über Chat oder Dateien geteilt.

**Lösung:** `forge-env` ist ein Open-Source-CLI für Secrets und Umgebungsvariablen. Agenten und Menschen können Secrets speichern, nutzen und verteilen. **forge-env selbst gibt nie einen Klartext-Wert aus.** Ausgaben von Programmen, die `run` startet, werden maskiert (FR-11). Die einzige gewollte Ausnahme ist das Anzeigen eines Werts im Web-Dashboard (FR-30). Ein globaler Store macht Keys in allen Projekten wiederverwendbar. Ein selbst gehosteter Team-Server teilt Projekt-Secrets mit Rechten und Audit-Log.

**Nutzer:**
- Einzelne Entwickler auf Windows, macOS und Linux, die mit KI-Agenten arbeiten, z. B. Claude Code, Codex oder Cursor.
- KI-Agenten, die die CLI im Auftrag des Nutzers aufrufen.
- Kleine Teams, zuerst das eigene Team des Product Owners, die einen gemeinsamen Server betreiben.

**Erfolgskriterien:**
- Der Product Owner ersetzt sein heutiges `envault` vollständig, ohne ein Secret zu verlieren.
- Ein fremder Nutzer kann nach README in unter 5 Minuten installieren, ein Secret speichern und `run` nutzen, auf jedem der drei Systeme.
- Kein CLI-Befehl schreibt einen Secret-Wert, ein Service-Token oder eine Sitzung auf stdout, stderr, in Logs oder in Dateien. Ausgenommen sind die verschlüsselten Dateien von forge-env: Store, Zwischenspeicher und Backup.
- Das eigene Team nutzt Release 2 für mindestens ein echtes Projekt.

## Scope

### In scope — Release 1.0 (lokale CLI)
Alle Anforderungen FR-01 bis FR-16 und NFR-01 bis NFR-10.

### In scope — Release 2.0 (Team-Server)
Alle Anforderungen FR-20 bis FR-31 und NFR-20 bis NFR-26.

Release 1 wird zuerst veröffentlicht. Release 2 baut darauf auf, ohne Bruch des Store-Formats oder der Projektdatei.

### Später, ausdrücklich nicht in diesem Umfang
- Gehosteter SaaS-Betrieb mit mehreren Teams pro Server. Das Datenmodell darf das aber nicht verbauen.
- Ende-zu-Ende-Verschlüsselung im Team (Option A wurde abgelehnt).

### Non-goals
- MCP-Server.
- Sprachen außer Englisch in CLI, Dashboard und Doku.
- Login mit E-Mail und Passwort, E-Mail-Versand.
- Schutz gegen einen Agenten, der gezielt eigenen Code schreibt, um Secrets zu lesen. Er läuft als derselbe Benutzer. Das wird in README und SECURITY.md offen genannt.
- Schutz gegen ein Kindprogramm von `run`, das Werte bewusst nach außen sendet.

## User journeys and UX

**J1 — Erstes Secret (Einzelnutzer):** Der Nutzer installiert per `npm i -g forge-env`. Er kopiert einen API-Key und sagt dem Agenten: „Speichere OPENAI_API_KEY global.“ Der Agent ruft `forge-env add OPENAI_API_KEY` auf. Der Wert kommt aus der Zwischenablage, die danach geleert wird. Die Ausgabe zeigt Name, Ort und Fingerprint, nie den Wert. Beim ersten Aufruf mit leerem Store wird der Master-Key automatisch erzeugt und im Schlüsselspeicher abgelegt, ohne Rückfrage.

**J2 — Projekt einrichten:** Im Repo ruft der Nutzer oder Agent `forge-env init` auf. Das legt `.forge-env.json` an, mit Projektname und Pflicht-Keys aus `.env.example`, falls vorhanden. `forge-env check` zeigt fehlende Keys und schlägt passende vorhandene Keys vor. `forge-env map DATABASE_URL NEON_URL_SHOPX` trägt eine Zuordnung ein. `forge-env run -- npm run dev` startet die App mit allen Secrets. Ausgaben der App, die ein Secret enthalten, erscheinen maskiert.

**J3 — Deploy-Secrets setzen:** `forge-env sync gh` schreibt alle Projekt-Secrets als GitHub-Actions-Secrets. `forge-env sync vercel --env production` schreibt die Production-Werte nach Vercel. Klartext fließt nur per stdin an `gh` bzw. `vercel`.

**J4 — Migration:** Ein bestehender `envault`-Nutzer startet forge-env zum ersten Mal. forge-env findet `~/.envault/store.json` und weist einmal auf `forge-env migrate` hin, ohne nachzufragen oder zu blockieren. `migrate` übernimmt alle Einträge und meldet die Anzahl. Die alte Datei bleibt unverändert liegen.

**J5 — Rechnerwechsel:** `forge-env backup ~/fe.backup` fragt im Terminal nach einer Passphrase. Auf dem neuen Rechner stellt `forge-env restore ~/fe.backup` alles wieder her.

**J6 — Team (Release 2):** Ein Owner meldet sich mit `forge-env login` an (GitHub Device-Flow). Im Repo bindet `forge-env link` das Projekt an den Server, ähnlich wie `vercel link`. Danach schreiben `add` und `rm` auf den Server. `run` nutzt die Team-Werte. Der Owner lädt per CLI oder Dashboard Mitglieder ein. Ein Teammitglied klont das Repo, führt `forge-env login` und `forge-env link` aus und kann sofort `run` nutzen.

**UX-Regeln:**
- Alle Ausgaben sind auf Englisch, kurz und gut maschinenlesbar. Fehler nennen den nächsten Schritt, z. B. „Copy the value, then run …“.
- `--json` gibt für `ls`, `check` und `status` eine stabile, maschinenlesbare Ausgabe ohne Werte aus.
- Exit-Codes sind dokumentiert: 0 = ok, 1 = Fehler, eigener Code für „Pflicht-Keys fehlen“.
- Interaktive Eingaben wie Passphrase und Bestätigungen laufen direkt über das Terminal. Ohne TTY brechen sie mit einer klaren Meldung ab.
- Dashboard: shadcn/Tailwind, wenig Text, Desktop und 390 px Breite, mit Lade-, Leer- und Fehlerzuständen.

## Functional requirements

Priorität: **P1** = Kern des Releases, **P2** = gehört zum Release, kann später in der Reihenfolge kommen. Beide sind Pflicht für den Release.

### Release 1.0 — lokale CLI

**FR-01 Store und Verschlüsselung (P1)**
Jeder Wert wird mit age (X25519) verschlüsselt. Den Schlüssel erzeugt forge-env beim ersten Gebrauch automatisch. Er liegt im Schlüsselspeicher des Systems: Windows Credential Manager bzw. DPAPI, macOS Keychain, Linux Secret Service. Der Nutzer gibt dafür nie etwas ein. Der Store liegt in einem Benutzerverzeichnis und enthält nur Ciphertext und Metadaten.
Ein neuer Schlüssel entsteht nur bei leerem Store. Der Store merkt sich die ID seines Schlüssels. Ist der Schlüssel nicht lesbar, obwohl der Store Einträge hat, erzeugt forge-env nie einen neuen. Gründe dafür sind z. B. ein gesperrter Schlüsselspeicher, eine SSH-Sitzung ohne Secret Service oder ein zurückgesetzter Keychain. forge-env bricht dann ab und verweist auf `doctor` und `restore`.
- *AC:* Auf allen drei Systemen funktioniert `add` → `run`, ohne dass forge-env selbst eine Eingabe verlangt. Abfragen des Betriebssystems sind erlaubt, z. B. das Entsperren des Keychains.
- *AC:* Der Store enthält keinen Klartext-Wert und keinen ungesalzenen Hash eines Werts.
- *AC:* Wird der Schlüssel aus dem Schlüsselspeicher entfernt, bricht `add` mit Exit 1 ab, und der Store bleibt unverändert.

**FR-02 Ausweg ohne Schlüsselspeicher (P1)**
Fehlt der Schlüsselspeicher, z. B. auf Servern, in Containern, in WSL oder auf Linux ohne Desktop, legt forge-env eine Key-Datei an. Nur der eigene Benutzer darf sie lesen (0600). Er meldet das einmal deutlich. `forge-env doctor` zeigt, welcher Modus aktiv ist.
- *AC:* Auf einem Linux ohne Secret Service funktioniert `add` → `run`. Die Key-Datei hat die Rechte 0600.

**FR-03 Fingerprint (P1)**
`ls` und die Bestätigungen zeigen einen kurzen Fingerprint pro Wert. Damit lassen sich Werte vergleichen und Änderungen erkennen. Der Fingerprint wird mit einem Geheimnis gebildet. Ohne dieses Geheimnis lässt er sich nicht zurückrechnen, auch nicht bei kurzen Werten. Lokale Werte nutzen ein Geheimnis des Stores. Es ist Teil von Backup und Restore, damit Fingerprints nach einem Rechnerwechsel gleich bleiben. Team-Werte (Release 2) nutzen ein Geheimnis pro Projekt auf dem Server. So sehen alle Mitglieder und das Dashboard denselben Fingerprint. SECURITY.md nennt die Grenze: Wer als derselbe Benutzer `add` und `ls` nutzen kann, kann kurze Werte über Vergleiche erraten.
- *AC:* Derselbe Team-Wert zeigt bei zwei Mitgliedern denselben Fingerprint.

**FR-04 Secrets hinzufügen (P1)**
`add NAME` liest den Wert aus der Zwischenablage und leert sie danach. Unter Windows löscht forge-env den Eintrag mit dem Secret danach aus dem Zwischenablage-Verlauf, falls der Verlauf aktiv ist. Geht das nicht, erscheint eine Warnung. Cloud-Sync der Zwischenablage nennt SECURITY.md als Grenze. `--stdin` liest von stdin. `--prompt` fragt mit verdeckter Eingabe im Terminal. Optionen: `--project`/`-p`, `--env`, `--global`. Überschreibt `add` einen Wert, zeigt die Ausgabe den alten und den neuen Fingerprint.
- *AC:* Leere Zwischenablage oder leere Eingabe führt zu einem Abbruch mit Hinweis. Es wird nichts gespeichert.
- *AC:* Ohne Zugriff auf die Zwischenablage, z. B. über SSH, in einem Container oder auf Linux ohne Clipboard-Tool, bricht `add` mit Hinweis auf `--stdin` bzw. `--prompt` ab.
- *AC:* Der Wert erscheint in keiner Ausgabe.

**FR-05 Import (P1)**
`import <datei>` und `import --clip` übernehmen dotenv-Inhalte: Kommentare, `export`, Anführungszeichen und `=` im Wert. Mehrzeilige Werte in Anführungszeichen werden unterstützt. Die Datei wird intern gelesen. Die Ausgabe listet nur Namen und Fingerprints.

**FR-06 Auflisten, Löschen, Umbenennen (P1)**
`ls` zeigt Name, Ebene (global/Projekt), Umgebung, Fingerprint, Datum und Herkunft (lokal/Team). Es zeigt nie Werte. Ohne Projekt zeigt es alles, im Projekt die wirksamen Werte. `rm NAME` löscht genau einen Eintrag, angegeben durch Ebene und Umgebung. `mv` benennt einen Eintrag um oder kopiert ihn.

**FR-07 Projektdatei (P1)**
`.forge-env.json` im Repo enthält: Projektname, Liste der Pflicht-Keys, optionale Zuordnungen (Projektname eines Keys → Name im Store). Sie enthält keine Werte und wird eingecheckt. forge-env sucht sie im aktuellen Ordner und darüber. `-p` überschreibt den Projektnamen.
- *AC:* In einem Unterordner des Repos funktioniert `run` ohne `-p`.
- *AC:* Außerhalb eines Projekts ohne `-p` nutzt `run` nur globale Werte und sagt das.

**FR-08 init, check, map (P1)**
- `init` legt die Projektdatei an. Den Projektnamen bildet es aus dem Ordnernamen, außer der Nutzer gibt einen an. Pflicht-Keys übernimmt es aus `.env.example`, falls vorhanden. Eine bestehende Datei überschreibt es nicht ohne `--force`.
- `check` listet je Pflicht-Key: vorhanden (mit Quelle) oder fehlt. Fehlt ein Key, nennt es bis zu drei ähnliche Namen aus dem Store als Kandidaten. Der Exit-Code ist ungleich 0, wenn etwas fehlt.
- `map NAME ZIEL` trägt eine Zuordnung ein, aber nur, wenn ZIEL im Store existiert.

**FR-09 Umgebungen (P1)**
Ein Key kann einen Standardwert und abweichende Werte pro Umgebung haben, z. B. `development`, `production` oder `preview`. Die Reihenfolge der Auflösung ist: Projekt plus Umgebung → Projekt → global plus Umgebung → global. Zuordnungen aus FR-07 werden vor dieser Suche angewendet. Standard-Umgebung für `run` ist `development`, wählbar mit `--env`.
- *AC:* Es gibt `DATABASE_URL` global und `DATABASE_URL` im Projekt mit `--env production`. Dann liefert `run --env production` den Projektwert und `run` ohne Option den globalen Wert.

**FR-10 run (P1)**
`run -- CMD ARGS` startet den Befehl mit allen wirksamen Secrets als Umgebungsvariablen. Argumente werden ohne Shell-Interpretation weitergegeben, außer der Nutzer wählt `--shell`. Fehlen Pflicht-Keys, bricht `run` vor dem Start ab, nennt alle fehlenden Keys und nutzt den eigenen Exit-Code. `--allow-missing` erlaubt den Start trotzdem. Der Exit-Code des Kindprozesses wird durchgereicht.
- *AC:* Unter Windows funktioniert `run -- npm run dev` ohne `--shell`, also auch für `.cmd`-Shims. Argumente mit Leerzeichen und Sonderzeichen (`&`, `^`, `"`) kommen unverändert im Kindprozess an.

**FR-11 Maskieren der Ausgabe (P1)**
`run` ersetzt Secret-Werte in stdout und stderr des Kindprozesses durch `[REDACTED:NAME]`. Das gilt für den Rohwert und für die gängigen Kodierungen Base64, Hex und URL-Encoding. Interaktive Programme dürfen nicht kaputtgehen. Das Maskieren ist nach bestem Bemühen möglich. Ist es für ein Programm hinderlich, gibt es eine dokumentierte Option zum Abschalten. Sie gibt eine Warnung auf stderr aus und liegt außerhalb des Kein-Klartext-Versprechens. Die Agenten-Leitplanken verbieten sie. Sehr kurze Werte unter einer Mindestlänge werden nicht maskiert, und `run` meldet das mit dem Namen des Keys. README und SECURITY.md nennen die Grenzen: Teilwerte und andere Umformungen werden nicht erkannt.
- *AC:* `run -- node -e "console.log(process.env.X)"` zeigt `[REDACTED:X]`, nicht den Wert.
- *AC:* Ein Wert, den das Kindprogramm in zwei getrennten Schreibaufrufen ausgibt, wird trotzdem maskiert.
- *AC:* Eine festgelegte Liste interaktiver Programme läuft unter `run` auf allen drei Systemen bis zum Ende, z. B. ein readline-Prompt und `npm init`.

**FR-12 sync (P1)**
`sync gh [--repo o/r]` und `sync vercel [--env …]` übertragen die wirksamen Werte eines Projekts. Der Klartext fließt nur über stdin. Vor dem Senden zeigt die Ausgabe Ziel und Liste der Namen. Ein Fehler bei einem Key bricht nicht den Rest ab, wird aber am Ende gemeldet. Die Vercel-Umgebung folgt der forge-env-Umgebung. `--dry-run` zeigt nur, was passieren würde.

**FR-13 Backup und Restore (P1)**
`backup <datei>` schreibt den persönlichen Store mit Metadaten und Fingerprint-Geheimnis in eine Datei. Der Team-Zwischenspeicher und die Werte gebundener Projekte sind nicht enthalten. Die Datei ist mit einer Passphrase verschlüsselt. Die Passphrase wird zweimal verdeckt im Terminal abgefragt. `restore <datei>` stellt die Daten auf jedem System wieder her. Bei Konflikten fragt es nach: überspringen, überschreiben oder für alle. Ohne TTY brechen beide ab.
- *AC:* Ein Backup von Windows lässt sich auf macOS und Linux wiederherstellen. Danach stimmen alle Namen und Werte überein, geprüft über `run`.

**FR-14 Migration von envault (P1)**
Gibt es `~/.envault/store.json`, weist forge-env einmal auf `forge-env migrate` hin. Es fragt nicht nach und blockiert nicht. `migrate` läuft ohne Rückfrage und übernimmt das alte Format `{version:1, secrets:[{name, project, cipher, fp, createdAt}]}` so:
- `project == "global"` wird zur globalen Ebene, jeder andere Wert zu einem Projekt mit diesem Namen.
- Alle Einträge werden ohne Umgebung als Standardwert übernommen. `createdAt` bleibt erhalten.
- `cipher` wird per DPAPI entschlüsselt und mit age neu verschlüsselt. Der alte `fp` wird verworfen und nach FR-03 neu berechnet.

Fehlerfälle: Ist die Datei nicht lesbar oder kaputt, bricht `migrate` ab und übernimmt nichts. Einträge, die sich nicht entschlüsseln lassen, werden einzeln mit Namen gemeldet. Der Exit-Code ist dann ungleich 0, und die Migration gilt nicht als erledigt. Bei einer Wiederholung werden bestehende forge-env-Einträge nicht überschrieben, sondern übersprungen und gemeldet. Die alte Datei bleibt immer unverändert. Migration ist nur unter Windows möglich, weil die alten Werte mit DPAPI verschlüsselt sind.
- *AC:* Pro altem Projekt berechnet ein Kindprozess unter `envault run` und unter `forge-env run` einen Hash über alle Werte. Die Hashes stimmen überein.
- *AC:* Ein Test-Store mit einem globalen und einem projektbezogenen Eintrag gleichen Namens wird korrekt auf beide Ebenen verteilt.

**FR-15 Agenten-Leitplanken (P1)**
`forge-env agent setup` richtet auf Wunsch ein: einen Textblock in `AGENTS.md` und/oder `CLAUDE.md` des Projekts oder global, und Deny-Regeln für Claude Code (Store-Verzeichnis, Key-Datei, `.env`-Dateien). Bestehende Inhalte bleiben erhalten. Ein erneuter Aufruf ändert nichts doppelt. Das README dokumentiert dasselbe zum manuellen Einrichten.

**FR-16 doctor (P2)**
`doctor` prüft: Schlüssel-Modus, Lesbarkeit des Stores, Version des Store-Formats, Projektdatei, `gh` und `vercel` vorhanden. Es zeigt keine Werte.

### Release 2.0 — Team-Server

**FR-20 Server-Betrieb (P1)**
Ausgeliefert wird ein Docker-Image mit einer Beispiel-`docker-compose.yml`. Eine Installation gehört genau einem Team. Der Server läuft nur hinter HTTPS. Konfiguriert wird über Umgebungsvariablen: GitHub-OAuth-App, Server-Schlüssel, öffentliche URL, erster Owner. Die Doku beschreibt Installation, Update, Backup und Restore des Servers.

**FR-21 Verschlüsselung auf dem Server (P1)**
Der Server verschlüsselt jeden Wert, bevor er ihn speichert, mit einem Server-Schlüssel, der nicht in der Datenbank liegt. Ein Datenbank-Dump allein gibt keine Werte preis. Der Server-Schlüssel lässt sich rotieren, ohne dass Daten verloren gehen.

**FR-22 Login (P1)**
Menschen melden sich mit GitHub an. Die CLI nutzt den Device-Flow (`forge-env login`, `logout`, `whoami`). Die CLI-Sitzung wird lokal verschlüsselt im Schlüsselspeicher abgelegt. Nur GitHub-Nutzer, die eingeladen sind, erhalten Zugang.

**FR-23 Rollen (P1)**
Rollen gelten pro Projekt:
- **Owner:** alles, dazu Mitglieder verwalten, Service-Tokens verwalten, Projekt löschen.
- **Member:** Secrets nutzen, anlegen, ändern und löschen, dazu `sync`.
- **Viewer:** nur nutzen.

Pro Umgebung lassen sich Schreibrechte einschränken, z. B. darf ein Member `production` nur nutzen. `sync` für eine Umgebung braucht Schreibrechte auf diese Umgebung. Nur nutzen zu dürfen reicht nicht. Der Server prüft jede Anfrage. Die CLI und das Dashboard blenden nur aus.
- *AC:* Ein Viewer erhält beim Ändern eine klare Fehlermeldung, und der Wert bleibt unverändert, über CLI und über die API direkt.

**FR-24 Mitglieder verwalten (P1)**
`forge-env team add|rm|ls|role` und das Dashboard laden GitHub-Nutzer ein, ändern Rollen und entfernen Mitglieder. Beim Entfernen werden alle Sitzungen des Mitglieds sofort ungültig. Die Ausgabe nennt die Secrets, die das Mitglied lesen konnte, als Kandidaten zum Rotieren. Ein Widerruf verhindert nur neuen Zugriff. Bereits geladene Werte gelten als kompromittiert. So steht es auch in SECURITY.md.

**FR-25 Projekt binden (P1)**
`forge-env link` bindet das Projekt der Projektdatei an den Server. Fehlt das Projekt auf dem Server, legt der Owner es an. `unlink` hebt die Bindung auf. Die Bindung steht in der Projektdatei: Server-URL und Projekt-ID, ohne Tokens. So erben alle, die das Repo klonen, die Bindung. Bestehende lokale Projekt-Secrets lassen sich beim ersten `link` auf den Server übernehmen, nach Rückfrage.

**FR-26 Server als einzige Quelle (P1)**
Bei gebundenen Projekten schreiben `add`, `import`, `rm` und `mv` direkt auf den Server. Lokal entstehen keine abweichenden Kopien. Die Auflösung aus FR-09 gilt weiter. Team-Projektwerte haben Vorrang vor dem persönlichen globalen Store. Der persönliche globale Store geht nie auf den Server.

**FR-27 Offline-Zwischenspeicher (P1)**
`run` und `sync` holen die Werte vom Server. Sie speichern sie lokal mit dem age-Schlüssel des Nutzers verschlüsselt. Ohne Verbindung nutzt `run` den Zwischenspeicher und meldet, wie alt er ist. Ohne Verbindung sind Schreibbefehle mit klarer Meldung gesperrt. Ist der Server erreichbar, nutzt `run` nie den Zwischenspeicher. Nur bei einem Netzwerkfehler greift es darauf zurück, nicht bei Antworten des Servers. Bei 401 oder 403 löscht die CLI den Zwischenspeicher des Projekts und bricht ab. Der Zwischenspeicher hat ein Höchstalter. Danach verweigert `run` den Start.
- *AC:* Ein entferntes Mitglied mit erreichbarem Server erhält beim nächsten `run` einen Abbruch, und sein Zwischenspeicher ist danach gelöscht.

**FR-28 Service-Tokens (P1)**
Owner legen Tokens an, je für ein Projekt und eine Umgebung. Sie sind nur lesend, widerrufbar und haben optional ein Ablaufdatum. Ein Token wird nur einmal bei der Erstellung angezeigt, und zwar nur im Dashboard. Die CLI kann Tokens anlegen, gibt sie aber nie aus. Sie legt das Token in die Zwischenablage und meldet das. In CI nutzt `forge-env run` das Token über eine Umgebungsvariable.

**FR-29 Audit-Log (P1)**
Der Server protokolliert: Login, Lesen von Werten (wer, welches Projekt, welche Umgebung, welche Keys), Änderungen, Anzeigen im Dashboard, Änderungen an Mitgliedern, Rollen und Tokens. Das Log enthält nie Werte. Owner sehen es im Dashboard und per `forge-env audit`.

**FR-30 Web-Dashboard (P1)**
Funktionen: Login mit GitHub, Projekte, Secrets (Name, Umgebung, Fingerprint, geändert von, Datum), anlegen, ändern und löschen nach Rolle, Mitglieder und Rollen, Service-Tokens, Audit-Log. **Anzeigen eines Werts** dürfen nur Owner und Member. Dafür ist eine erneute GitHub-Anmeldung in den letzten 5 Minuten nötig. Der Wert wird nur auf Klick angezeigt, ist nach 30 Sekunden wieder verborgen, und jede Anzeige wird protokolliert. Gegen CSRF und XSS ist das Dashboard geschützt. Die Sitzungen sind sicher.

**FR-31 sync aus dem Team (P2)**
`sync gh` und `sync vercel` funktionieren bei gebundenen Projekten mit den Team-Werten. Dafür sind Schreibrechte auf die Umgebung nötig (FR-23). Ein Viewer darf das nicht.

## Cross-cutting and nonfunctional requirements

### Release 1.0

- **NFR-01 Kein Klartext:** Kein Befehl schreibt einen Secret-Wert, ein Service-Token oder eine Sitzung auf stdout oder stderr, in Logs, Fehlermeldungen, Stacktraces oder unverschlüsselte Dateien. Die Ausgabe von Kindprozessen unter `run` wird nach bestem Bemühen maskiert (FR-11). Ein automatischer Test führt jeden Befehl mit bekannten Testwerten aus, `run` mit eingeschaltetem Maskieren. Er prüft, dass die Werte nirgends erscheinen, und dass die Option zum Abschalten eine Warnung ausgibt.
- **NFR-02 Plattformen:** Windows 10/11, macOS (aktuelle und vorige Version, arm64 und x64), Linux (glibc, mit und ohne Secret Service). CI testet auf allen drei Systemen.
- **NFR-03 Installation:** Die Installation läuft über `npm i -g forge-env` und `npx forge-env`. Native Bausteine, die auf einem System nicht bauen, dürfen die Installation nicht scheitern lassen. Das gilt auch für eine eventuelle Terminal-Emulation für FR-11. Die Mindestversion von Node ist dokumentiert.
- **NFR-04 Datensicherheit:** Der Store wird atomar geschrieben, sodass ein Abbruch ihn nicht beschädigt. Eine Sperre verhindert, dass parallele Aufrufe sich gegenseitig Einträge löschen. Store-Dateien haben nur Benutzerrechte.
- **NFR-05 Format:** Das Store-Format ist versioniert. Spätere Versionen migrieren automatisch und ohne Verlust. Das Format ist so angelegt, dass Team-Projekte, Umgebungen und ein späterer Mandant hinzukommen können.
- **NFR-06 Leistung:** `run` mit 50 Secrets startet den Kindprozess in unter 1 Sekunde, gemessen ohne Netzwerk. Es gibt keinen eigenen Prozess pro Secret.
- **NFR-07 Abhängigkeiten:** Es werden wenige, gepflegte Bibliotheken genutzt, für age und den Zugriff auf den Schlüsselspeicher. Keine eigene Krypto: forge-env nutzt geprüfte Verfahren.
- **NFR-08 Veröffentlichung:** README (Englisch), CHANGELOG (Keep a Changelog, SemVer), LICENSE (MIT), SECURITY.md (Bedrohungsmodell, ehrliche Grenzen, Meldeweg), CONTRIBUTING.md, Vorlagen für Issues und PRs, CI, Release-Ablauf zu npm. Die README enthält: Installation, Schnellstart, alle Befehle, Projektdatei, Umgebungen, Agenten-Setup, Migration von envault, Grenzen.
- **NFR-09 Tests:** Automatische Tests für Auflösung, Parser, Migration, Maskieren, Backup/Restore, Rechte und den Kein-Klartext-Test aus NFR-01.
- **NFR-10 Sprache:** Alle Texte in CLI, Doku und Repo sind auf Englisch.

### Release 2.0

- **NFR-20 Server-Sicherheit:** Jede API-Anfrage wird authentifiziert und je Projekt, Umgebung und Rolle autorisiert. Es gibt Rate-Limits für Login und Token-Nutzung. Werte erscheinen nie in Server-Logs. Abhängigkeiten werden auf Schwachstellen geprüft.
- **NFR-21 Betrieb:** Der Server startet mit einem Befehl per Docker Compose. Er ist ressourcenarm genug für einen kleinen VPS. Daten lassen sich mit einem dokumentierten Befehl sichern und wiederherstellen.
- **NFR-22 Kompatibilität:** CLI 2.x funktioniert ohne Server genau wie 1.x. Projektdateien aus 1.x bleiben gültig.
- **NFR-23 Versionen:** CLI und Server tauschen ihre API-Version aus. Ist die Version nicht kompatibel, meldet die CLI klar, was zu aktualisieren ist.
- **NFR-24 SaaS-fähig:** Das Datenmodell des Servers hat einen Organisationsbezug, auch wenn es nur eine Organisation gibt.
- **NFR-25 Dashboard-Qualität:** Das Dashboard nutzt shadcn/Tailwind und ist auf Englisch. Es funktioniert auf Desktop und bei 390 px Breite. Es ist per Tastatur bedienbar, mit sinnvollen Labels. Lade-, Leer- und Fehlerzustände sind vorhanden.
- **NFR-26 Tests:** Der Kein-Klartext-Test aus NFR-01 deckt auch alle Release-2-Befehle ab: `login`, `link`, `team`, `audit` und das Anlegen von Tokens. Es gibt API-Tests für jede Rolle gegen jede Aktion, auch für `sync` mit nur nutzbarer Umgebung, einen E2E-Test für Login → link → add → run mit einem zweiten Nutzer, und Dashboard-Tests der Hauptabläufe.

## Decisions and open questions

### Bestätigte Entscheidungen
1. Das Projekt wird open source weiterentwickelt, nicht durch ein bestehendes Tool ersetzt. Name: **forge-env** (npm frei, Stand 2026-12-06).
2. Windows, macOS und Linux. Der Master-Key wird automatisch im Schlüsselspeicher gespeichert, ohne Eingabe.
3. Verschlüsselung mit age (X25519) pro Wert. Maskieren der Ausgabe bei `run`. Beide Ideen stammen von MildyNora/envault (MIT).
4. Verlustfreie Migration aus `envault`.
5. Kein MCP-Server. Nur CLI plus Anleitung für Agenten.
6. Nur Englisch.
7. Projektdatei mit Pflicht-Keys und Zuordnungen, mit `init`, `check` und `map`.
8. Optionale Umgebungen mit der Reihenfolge aus FR-09.
9. Backup und Restore mit Passphrase.
10. Der Team-Server gehört zum Umfang. Der Server verschlüsselt selbst (Option B, kein Ende-zu-Ende).
11. Der Server hat CLI und Web-Dashboard.
12. Login mit GitHub, plus Service-Tokens.
13. Bei gebundenen Projekten ist der Server die einzige Quelle. Gebunden wird per `link`, wie bei Vercel.
14. Drei Rollen mit Rechten pro Umgebung.
15. Selbst gehostet, ein Team pro Server. SaaS kommt eventuell später.
16. Reihenfolge: Release 1.0 (CLI) vor Release 2.0 (Server).

### An den Coding-Agenten delegiert (mit Leitplanken)
- Sprache und Stack von CLI, Server und Datenbank. Leitplanke: Die CLI bleibt per npm installierbar. Der Server ist leicht zu betreiben und zu sichern.
- Store-Format, Dateiorte, genaue Befehls- und Optionsnamen, sofern nicht oben festgelegt.
- Werte für Fristen, Rate-Limits und Zeitabstände des Zwischenspeichers, sofern nicht oben festgelegt.
- Wie das Maskieren technisch umgesetzt wird, im Rahmen von FR-11.

### Vorschläge, die mit der Freigabe übernommen wurden
- Key-Datei als Ausweg ohne Schlüsselspeicher (FR-02).
- Erneute Anmeldung und Ausblenden nach 30 Sekunden beim Anzeigen im Dashboard (FR-30).
- Fingerprint mit Geheimnis des Stores (FR-03).

### Offene Punkte (nicht blockierend)
- Markenrecht für „forge-env“ wurde nicht geprüft. Das sollte der Product Owner vor dem ersten öffentlichen Release kurz prüfen.
- Der npm-Name ist erst sicher, wenn er reserviert ist. Er sollte früh mit einer 0.x-Version belegt werden.

### Kompatibilität
- Bestehende `envault`-Daten gehen nicht verloren (FR-14). Der Befehl `envault` muss nicht weiter existieren.
- Nicht in diesem Dokument genannte Ideen sind keine freigegebene Arbeit.
