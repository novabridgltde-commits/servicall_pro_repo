#!/usr/bin/env bash
# ✅ FIX CTO PERMANENT — À EXÉCUTER APRÈS CHAQUE LIVRAISON MANUS
# Retire automatiquement toute origine *.manus.computer du fichier .env
# Usage: bash scripts/purge-manus-origins.sh [path/to/.env]

ENV_FILE="${1:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "[purge-manus-origins] Fichier $ENV_FILE introuvable"
  exit 1
fi

# Sauvegarde avant modification
cp "$ENV_FILE" "${ENV_FILE}.bak"

python3 - << 'PYEOF'
import sys, re

env_file = sys.argv[1] if len(sys.argv) > 1 else ".env"
with open(env_file, "r") as f:
    content = f.read()

def clean_line(line):
    if not line.startswith("ALLOWED_ORIGINS="):
        return line
    origins = line.replace("ALLOWED_ORIGINS=", "").split(",")
    clean = [o.strip() for o in origins if "manus.computer" not in o and o.strip()]
    if not clean:
        clean = ["http://localhost:5000"]
    return "ALLOWED_ORIGINS=" + ",".join(clean)

lines = [clean_line(l) for l in content.splitlines()]
with open(env_file, "w") as f:
    f.write("\n".join(lines) + "\n")

print(f"[purge-manus-origins] {env_file} nettoyé.")
PYEOF "$ENV_FILE"
