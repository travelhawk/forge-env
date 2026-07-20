# Leitplanken für KI-Agenten (envault)

## 1. Deny-Rules — in `~/.claude/settings.json` mergen

Verhindert, dass der Agent den Vault-Store oder .env-Dateien direkt liest:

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

## 2. Absatz für die globale `~/.claude/CLAUDE.md`

```markdown
# Secrets-Konvention (envault)

- Env-Variablen/Secrets werden NIE im Klartext gelesen, ausgegeben oder in
  Dateien geschrieben. Kein `cat .env`, kein `env`-Dump, kein Echo von Keys.
- Secrets liegen in envault (`envault ls` zeigt Namen + Fingerprints).
- Neues Secret nötig? Den Nutzer bitten, den Wert in die Zwischenablage zu
  kopieren, dann: `envault add NAME -p <projekt>`.
- Selbst generierte Secrets (JWT-Secret, DB-Passwort): erzeugen und direkt
  per Pipe speichern, ohne den Wert auszugeben:
  `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | envault add JWT_SECRET -p <projekt> --stdin`
- Apps starten: `envault run -p <projekt> -- <befehl>`.
- CI/Deploy befüllen: `envault sync gh -p <projekt>` bzw.
  `envault sync vercel -p <projekt> --target production` (nur nach Ansage).
- Fehlt ein Secret, bricht der Start kontrolliert ab — dann den Nutzer um den
  Wert bitten (Clipboard-Flow), niemals Platzhalter-Werte einsetzen.
```
