# envault

Lokaler Secrets-Backlog für KI-gestützte Entwicklung auf Windows. Kernidee:
**Die KI kann Secrets speichern, verwenden und verteilen — aber es existiert
kein Befehl, der einen Klartext-Wert ausgibt.**

Verschlüsselung: Windows DPAPI, gebunden an dein Benutzerkonto. Kein Keyfile,
kein Masterpasswort, nichts zu verwalten. Store: `~/.envault/store.json`
(enthält nur Ciphertext + SHA256-Fingerprints).

## Workflow

```text
Du:  kopierst den API-Key aus dem Dashboard (Strg+C)
Du:  "Füge STRIPE_SECRET_KEY für Projekt shopx hinzu"
KI:  envault add STRIPE_SECRET_KEY -p shopx        ← Wert: Clipboard → DPAPI, Clipboard wird geleert
KI:  envault run -p shopx -- npm run dev           ← Secrets nur im Kindprozess
KI:  envault sync gh -p shopx                      ← GitHub-Actions-Secrets, Klartext nur via stdin-Pipe
KI:  envault sync vercel -p shopx --target production
```

Der Klartext durchläuft dabei nie den KI-Kontext: `add` liest und verschlüsselt
direkt in PowerShell, `run` injiziert nur in den Kindprozess, `sync` pipet per
stdin an `gh`/`vercel`.

## Befehle

| Befehl | Zweck |
|---|---|
| `envault add NAME [-p projekt] [--stdin]` | Einzelwert speichern (Default-Quelle: Zwischenablage) |
| `envault import <datei> [-p projekt]` | Ganze `.env` auf einmal importieren (Bulk-Seed) |
| `envault import --clip [-p projekt]` | Kopierten `KEY=VALUE`-Block auf einmal importieren |
| `envault ls [-p projekt]` | Namen + Fingerprints (nie Werte) |
| `envault rm NAME -p projekt` | Löschen |
| `envault run -p projekt -- CMD` | Befehl mit injizierten Secrets (global + projekt) |
| `envault sync gh -p projekt [--repo o/r]` | Nach GitHub Actions |
| `envault sync vercel -p projekt [--target …]` | Nach Vercel |

Projekt `global` (Default bei `add`/`import`) gilt für alle Projekte;
projekteigene Einträge überschreiben globale gleichen Namens. Deshalb: den
globalen Vault **einmal** befüllen (z.B. `envault import alte-projekt/.env`
je Quelle) — danach injiziert `envault run -p <projekt>` jedes globale Secret
automatisch in jedes Projekt, ohne erneuten Import.

`import` liest die Datei intern (Node `fs`), nicht über ein Editor-/Read-Tool —
der Klartext gelangt so nie in den KI-Kontext, selbst wenn die KI den Import
auslöst und `.env`-Dateien laut Deny-Rules gar nicht lesen darf.

## Ehrliche Grenzen

- **Kein Schutz gegen eine KI, die aktiv lesen will.** Sie läuft als dein
  Benutzer und könnte eigenen DPAPI-Code schreiben. Geschützt wird gegen das
  realistische Risiko: Klartext, der beiläufig in Kontext, Logs oder
  Transcripts gerät und von dort (z.B. via Prompt-Injection + Web-Zugriff)
  abfließen kann. Die Deny-Rules unten erhöhen die Hürde zusätzlich.
- **DPAPI ist an Benutzer + Maschine gebunden.** Der Store ist auf einem
  anderen Rechner wertlos — Originale zusätzlich im Passwort-Manager sichern.
- `sync` überträgt Werte an GitHub/Vercel — das ist der Zweck, aber bewusst
  auslösen, nicht automatisch.

## Claude-Code-Leitplanken

In `~/.claude/settings.json` (siehe `claude-guardrails.md`):

```json
{
  "permissions": {
    "deny": [
      "Read(//~/.envault/**)",
      "Read(.env)",
      "Read(.env.*)",
      "Read(**/.env)",
      "Read(**/.env.*)"
    ]
  }
}
```
