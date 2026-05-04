# Rapport d'Audit CTO & Stabilisation - Servicall V8

## 1. État du Build Production
- **Client (Vite)** : Build stable, assets optimisés générés dans `dist/public`.
- **Serveur (esbuild)** : Build stable, bundle généré dans `dist/index.js`.
- **Dépendances** : Installation complète via `pnpm`. Dépendances natives compilées pour l'environnement cible.

## 2. Corrections Majeures Appliquées
- **Couche DB (server/db.ts)** : Ajout des helpers Stripe (`getTenantIdByStripeCustomerId`, etc.) et de l'alias `getDb` pour éviter les erreurs `undefined` au runtime.
- **Workflow Engine** : Correction de l'action `SendWhatsAppAction` pour utiliser le service Twilio existant (`sendWhatsAppMessage`) au lieu d'un export inexistant.
- **Twilio Service** : Normalisation du préfixe `whatsapp:` pour éviter les doublons et assurer la compatibilité des numéros.
- **Lead Extraction** : Correction d'une clé dupliquée (`notes`) qui bloquait le build esbuild.
- **Observabilité** : Ajout d'alias de santé standards (`/health`, `/api/health`) pour la supervision de production.

## 3. Environnement de Production
- **PostgreSQL** : Schéma migré (95 tables). Utilisateur et base provisionnés.
- **Redis** : Connecté et opérationnel pour les files d'attente BullMQ et le cache.
- **Migrations** : Toutes les migrations Drizzle ont été appliquées avec succès.

## 4. Instructions de Déploiement
1. Configurer le fichier `.env` (voir `.env.production.example`).
2. Exécuter `pnpm install --frozen-lockfile`.
3. Provisionner la base : `node scripts/provision-local-prod.mjs`.
4. Lancer les migrations : `pnpm run db:migrate`.
5. Démarrer : `NODE_ENV=production pnpm run start:prod`.
