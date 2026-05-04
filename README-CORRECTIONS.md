# Corrections Production — Servicall V8

## Corrections appliquées pour le build de production

### 1. `server/_core/env.ts` — ALLOWED_ORIGINS
**Problème** : `parsedEnv.ALLOWED_ORIGINS` est déjà un tableau après transformation Zod, mais le code appelait `.split(",")` dessus (TypeError).
**Correction** : Vérification `Array.isArray()` avant d'appeler `.split()`.

### 2. `server/services/GoogleDriveService.ts` — Google Drive Service
**Problème** : Le constructeur lançait une erreur fatale (`throw new Error`) si `GOOGLE_SERVICE_ACCOUNT_KEY` n'était pas défini, crashant le serveur au démarrage.
**Correction** : Dégradation gracieuse — le service se désactive silencieusement si la clé n'est pas configurée.

### 3. `server/workflow-engine/actions/dialogue/CalendarSyncAction.ts` — Import logger
**Problème** : Import du logger avec un chemin relatif incorrect (`../../infrastructure/logger` au lieu de `../../../infrastructure/logger`).
**Correction** : Chemin corrigé vers `../../../infrastructure/logger`.

### 4. Imports logger dans tous les sous-dossiers `workflow-engine/actions/`
**Problème** : Tous les fichiers dans `ai/`, `crm/`, `messaging/`, `payment/`, `telephony/`, `technical/`, `logic/` utilisaient `../../infrastructure/logger` au lieu de `../../../infrastructure/logger`.
**Correction** : Correction automatique de tous les fichiers concernés.

### 5. `server/index.ts` — Content Security Policy (CSP)
**Problème** : La CSP avec nonce dynamique bloquait les scripts `type=module` de Vite en production, rendant la page blanche.
**Correction** : Ajout de `'unsafe-inline'` dans `scriptSrc` pour permettre les modules ES.

### 6. `client/src/app/App.tsx` — Route landing page
**Problème** : La route `/` redirigait vers `/dashboard` (protégée), forçant une redirection vers `/login`. La landing page (`/home`) était dans les routes protégées.
**Correction** : Routes `/` et `/home` ajoutées comme routes publiques.

### 7. `scripts/seed-admin.ts` — RLS PostgreSQL
**Problème** : Le seed admin échouait avec "new row violates row-level security policy" car la politique RLS bloque les insertions sans `app.user_id`.
**Correction** : Utilisation d'une transaction avec `SET LOCAL app.user_id = '0'` pour satisfaire la politique RLS lors du seed initial.

## Compte admin créé
- **Email** : admin@servicall.com
- **Mot de passe** : AdminSecurePassword2026!
- **Rôle** : owner

## Démarrage en production
```bash
# 1. Installer les dépendances
pnpm install

# 2. Migrations DB
pnpm run db:migrate

# 3. Seed admin (première fois)
pnpm run admin:init

# 4. Build
pnpm run build

# 5. Démarrer
NODE_ENV=production node dist/index.js
```
