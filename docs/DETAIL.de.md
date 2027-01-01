# Standard mode (WSL native) — 2.4.0

Autor: shuoli-roy · Repository: https://github.com/shuoli-roy/dsh-standard-wsl

Standard mode (WSL native) ist ein optionales Agent-Preset `standard-wsl` für DSH unter Windows mit WSL2. Modellgerichtetes Bash, Dateien, Suche, Python und Node laufen in Linux; Windows behält UI, Modellverbindungen, Zugangsdaten, Sitzungen und das manuelle Terminal. Es gibt keinen Fallback auf Windows-Werkzeuge, und das Bundle installiert keine Zugangsdaten, Distro-Images oder Laufzeiten.

## Installation

1. Öffne links in der Seitenleiste **Plugins → Add plugin**.
2. Empfohlen: Installiere die Git-Adresse mit Fixierung auf einen vollständigen 40-stelligen Commit:
   `git+https://github.com/shuoli-roy/dsh-standard-wsl.git#<vollständiger 40-stelliger Commit>`
   Die Release-Seiten des Repositorys nennen die Adresse mit dem tatsächlichen vollständigen Commit-SHA.
3. Alternativ lädst du die `.tgz` unter **Releases** herunter und installierst sie über denselben Einstieg. Git-Kopien lassen sich auf der Plugin-Seite mit einem Klick aktualisieren; `.tgz`- und Release-Kopien müssen manuell aktualisiert werden.

Erforderlich sind Windows mit WSL2 und eine installierte Linux-Distribution mit einem nicht-root Standardbenutzer. Starte nach der Installation eine **neue** Sitzung und wähle ausdrücklich **Standard mode (WSL native)**; das Bundle wählt es weder global aus noch ändert es das Standard-Windows-Preset. Wähle einen vorhandenen Linux-Workspace in der Workspace-Auswahl über `\\wsl.localhost\<distro>\<Linux-Pfad>`. Windows-Projekte bleiben über `/mnt/<drive>/...` nutzbar, mit drvfs/9p-Warnung und geringerer Leistung; ext4 wird empfohlen.

Bevor du das alte Paket `dsh-standard-wsl-roy` (2.3.1) entfernst, beende aktive Arbeit und sichere Profil sowie vorheriges Archiv. Mounte nicht beide Pakete gleichzeitig. Row-IDs, die Preset-ID `standard-wsl` und die Konfigurationsschlüssel bleiben gleich, aber die Modulnamen wurden von `dsh-standard-wsl-roy/...` zu `dsh-standard-wsl/...` geändert. Bestehende Profil-Overrides mit dem alten Modulpfad müssen das Präfix `name:` aktualisieren; Overrides nach Row-ID bleiben gültig. Für von Hand bearbeitete Profil-Patches ist dies keine verifizierte automatische Migration.

## Einstellungen und Richtlinie

Öffne links **Plugins → Standard mode (WSL native)** und dann die Settings-Seite. Die Plugin-Seite bietet **WSL policy settings** und das Update-Panel. Der Richtlinieneditor ändert die Zeile `wsl-policy-settings`:

- **defaultMode** — `workspace-write` (Standard), `read-only`, `danger-full-access` oder den nicht gesetzten Wert „Use preset default“. Er hat die niedrigste Priorität: Eine pro Aufruf genehmigte Eskalation steht über dem ausdrücklichen `sandbox/mode` der Sitzung, und dieser wiederum über `defaultMode`.
- **windowsWritableRoots** — zusätzliche beschreibbare Verzeichnisse, ein absoluter Pfad pro Zeile, etwa ein geprüftes `node_modules`-Verzeichnis des Windows-Profils oder ein Linux-Verzeichnis `/home/...`. Leer bedeutet keine. Pfade werden innerhalb der Distribution validiert; Symlink-Aliase, fehlende Pfade, fehlerhafte Einträge sowie geschützte System- oder temporäre Stammverzeichnisse werden abgelehnt. Schreibzugriffe außerhalb von Workspace, `/tmp` und gewährten Stammverzeichnissen werden abgelehnt und nicht mit weiteren Rechten wiederholt.

Die Settings-Seite zeigt effektive Werte und ob sie aus einer Benutzerüberschreibung oder dem Preset-Standard stammen; sie meldet schreibgeschützte Deployments, abgelehnte Schreibzugriffe und Revisionskonflikte. Eine Sitzung, die ausdrücklich `danger-full-access` wählt, ist nicht eingeschränkt und wird vom Preset nicht eingeengt; stattdessen warnt der Startbericht. `DSH_WSL_DEFAULT_MODE` und `DSH_WSL_WRITABLE_ROOTS` sind Fallbacks aus der Startumgebung, wenn die Zeile die Felder nicht gesetzt hat. Das Bearbeiten eines Profil-Patches ersetzt das gesamte Config-Objekt; behalte beide Felder, wenn du diesen Weg wählst.

## Funktionen und Grenzen

- Bash, Dateisystemwerkzeuge, WSL-native Suche, Python, Node und Abhängigkeitsprobes laufen in der gewählten WSL2-Distribution. Das Stock-`dsh-tool-bash` arbeitet über die WSL-Shell-Naht; die Suche bleibt WSL-nativ, weil die Stock-Suchzeile `rg.exe` unter Windows startet.
- Windows behält UI, Modellverbindungen, Zugangsdaten, Sitzungen und das **manuelle GUI-Terminal**. Das Seitenleisten-Terminal ist weiterhin das Windows-Terminal; starte für eine interaktive Linux-Shell selbst `wsl.exe`. `document_render`, `document_convert` und `document_recalculate` sind bewusst nicht verfügbar, weil das Host-Office-Werkzeug Windows-LibreOffice ausführt; `load_workspace_dependencies` liefert die Python- und Office-Pakete der Distribution.
- Befehle: `/wsl-environment` meldet die Startumgebung, `/wsl-path <path>` wandelt Linux- und Windows/UNC-Schreibweisen um, und `/wsl-doctor` liefert schreibgeschützte Diagnosen. `--probe` ist ein ausdrücklicher einmaliger Wegwerf-Schreibtest, der aufräumt und Fehler meldet. Die Toolchain wird manuell eingerichtet: Das Bundle führt nie sudo aus, installiert keine Systempakete und lädt keine Laufzeiten herunter. Fehlt `bubblewrap`, schlägt es in eingeschränkten Modi geschlossen fehl.
- Sicherheit: Ausgewählte Verzeichnisse werden nie stillschweigend umgelenkt; der ursprüngliche Workspace bleibt nach `cd` die Berechtigungswurzel; Dateischreibzugriffe behalten realpath-, Versions- und Atomveröffentlichungsprüfungen; eingeschränktes Bash maskiert Windows-Interop. Unbeteiligte Host-Dienste, Modellrouten oder Zugangsdaten werden nicht verändert.
- Für Dateilinks unter Windows: WSL-Sitzungen können den Schalter **WSL file links** in DSH UI Enhancement nutzen (nur Windows Desktop, standardmäßig aktiv, Standard Ubuntu). Er ordnet nur Vorschau/Öffnen von Dateilinks in WSL-Sitzungen zu und ist keine Sicherheits-Sandbox; öffne früher fehlgeschlagene Vorschau-Tabs erneut.

## Updates

Die Plugin-Seite liest die GitHub-Tags dieses Repositorys und zeigt die aktuelle Version sowie den neuesten Release. **Erneut prüfen** startet die Prüfung neu. Gibt es einen neueren Release und meldet DSH, dass diese Kopie aus dem erwarteten Git-Repository stammt, erscheint **Auf vX aktualisieren**. Der native Plugin-Manager von DSH deaktiviert das Plugin kurz, entfernt die alte Kopie, installiert die commit-gebundene Git-Angabe und stellt die vorherige Version wieder her, wenn die Installation scheitert. Ein Ersatzpaket kann einen vollständigen DSH-Neustart erfordern; folge der Neustart-Aufforderung des Managers. Neue Sitzungen erhalten die neue Preset-Revision, während bestehende Sitzungen im Speicher ihre vorherige Revision bis zum Neustart behalten.

Prüfergebnisse werden etwa eine Stunde lang zwischengespeichert. Netzwerk- oder GitHub-API-Limitfehler erscheinen im Panel, ohne die WSL-Host-Zeilen oder Richtlinieneinstellungen zu beeinträchtigen. Bei `.tgz`- und Release-Kopien lädst du das neue Archiv unter **Releases** herunter und ersetzt das Bundle über den DSH-Plugin-Manager. Bearbeite das Profil nicht von Hand, lösche keine installierten Module und schließe nicht allein aus einer gespeicherten Paketversion auf Erfolg; führe nach dem Upgrade in einer neuen Sitzung `/wsl-environment` und `/wsl-doctor` aus und bestätige die gewünschte Richtlinie.

## Attribution

Autor: shuoli-roy. Das WSL-Standard-Preset, die WSL-nativen Provider und diese Dokumentation werden vom Autor gepflegt. DSH und seine Client-/Host-Pakete gehören ihren jeweiligen Upstream-Projekten und unterliegen deren Lizenzen. Klassifikation des Update-Zustands und Versionsvergleich sind aus DS Harness Remote 0.7.0 (MIT, Copyright (c) liguobao) adaptiert; der Helfer delegiert Entfernen, Installation und Wiederherstellung an den DSH-Plugin-Manager.
