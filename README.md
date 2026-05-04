# SERVICALL V8 — Enterprise Ready (Hardened & Verified)

Ce dépôt contient la version **V8** durcie et industrialisée de Servicall. Tous les composants critiques ont été audités et corrigés pour un déploiement en production réelle.

## ✅ État de l'Audit V8 (Avril 2026)

- **Type Safety** : Réduction massive de la dette technique. Suppression des `@ts-nocheck` sur les services critiques (`Twilio`, `Auth`, `Security`, `AI`).
- **Dialer & Téléphonie** : Service Twilio raccordé aux flux réels avec gestion robuste des erreurs et des transferts.
- **Workflow Engine** : Moteur backend stabilisé et Frontend `WorkflowBuilder` typé avec tRPC.
- **Conformité RGPD** : Suppression des appels tiers non consentis (ipapi.co) et gestion dynamique des consentements par tenant.
- **Sécurité SaaS** : Isolation stricte des tenants (RLS) et middlewares de sécurité durcis.

## 🚀 Installation & Déploiement

### Pré-requis
*   Docker et Docker Compose (version 3.9 ou supérieure)
*   Node.js (version 20.x LTS ou supérieure — `engines: >=20.0.0`)
*   pnpm (version 9.x ou supérieure — `packageManager: pnpm@9.1.0`)

### Démarrage Rapide
```bash
# Installation des dépendances
pnpm install

# Validation du typage et build
pnpm typecheck
pnpm build

# Lancement via Docker
docker-compose up -d
```

## ⚙️ Configuration des Variables d'Environnement

Copiez `.env.example` et remplissez toutes les valeurs :

```bash
cp .env.example .env
```

**Variables obligatoires** (l'application refuse de démarrer si elles manquent) :

```dotenv
# Base de données
DATABASE_URL=postgresql://servicall:PASSWORD@localhost:5432/servicall
REDIS_URL=redis://localhost:6379

# Secrets critiques (minimum 32 caractères — générez avec : openssl rand -hex 32)
SESSION_SECRET=...
JWT_SECRET=...
JWT_REFRESH_SECRET=...
TENANT_JWT_SECRET=...
CSRF_SECRET=...
MASTER_KEY=...
ENCRYPTION_SALT=...

# Chiffrement AES-256 (exactement 32 caractères)
ENCRYPTION_KEY=...

# Services externes
OPENAI_API_KEY=sk-...
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
```

Voir `.env.example` pour la liste complète (62 variables documentées).

## 🛠 Architecture

- **Frontend** : React, TypeScript, TailwindCSS, tRPC Client.
- **Backend** : Node.js, Express, tRPC Server, Drizzle ORM.
- **Infrastructure** : PostgreSQL, Redis, BullMQ.
- **IA** : OpenAI GPT-4o, Moteur de dialogue propriétaire, Scoring de leads IA.

---
**Version: 8.0.0 (Verified Enterprise Production)**
**Audit & Refactoring par Manus AI**
**Date: 22 Avril 2026**
