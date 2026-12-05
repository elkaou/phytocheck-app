-- La base de production est TiDB/MySQL. La configuration Drizzle PostgreSQL
-- reste la source de typage ORM ; cette migration suit le dialecte accepté
-- par TiDB et doit être exécutée une seule fois.
ALTER TABLE devices
  ADD COLUMN searchPeriod varchar(7) NOT NULL DEFAULT '1970-01';

UPDATE devices
SET searchPeriod = DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m')
WHERE searchPeriod = '1970-01';
