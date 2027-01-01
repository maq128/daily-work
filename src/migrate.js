#!/usr/bin/env node
'use strict';
const dbm = require('./db');
const { cfg } = require('./config');

const out = dbm.migrate({ force: process.argv.includes('--rerun') });
const check = dbm.integrityCheck();
process.stdout.write(
  `migrations applied: ${out.applied.join(', ') || '(none, already up to date)'}\n` +
  `schema version: ${out.schema}\n` +
  `db file: ${cfg.dbFile}\n` +
  `integrity_check: ${check.ok ? 'ok' : 'FAILED'}  foreign_key_violations: ${check.fkViolations}\n`
);
dbm.close();
process.exit(check.ok ? 0 : 1);
