// Production entry (npm start): restore the database from the backup repo if one is
// configured, then start the server. Locally and in tests, server/index.js works alone.
const path = require('path');
const { restore } = require('./backup');
const DB_PATH = process.env.DB || path.join(__dirname, '..', 'statesync.db');
restore(DB_PATH).finally(() => { require('./index.js').start(); });
