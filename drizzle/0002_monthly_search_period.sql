-- Base de production : PostgreSQL (Render). Appliquée automatiquement au
-- démarrage du serveur par ensureDeviceSchema (server/db.ts) ; rejouable.
ALTER TABLE "devices"
  ADD COLUMN IF NOT EXISTS "searchPeriod" varchar(7) NOT NULL DEFAULT '1970-01';
