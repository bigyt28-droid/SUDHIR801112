'use strict';

// Deletes the SQLite database (and WAL sidecars) so the next start reseeds cleanly.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config');

for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbPath + suffix;
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
    console.log('removed', path.basename(file));
  }
}
console.log('Database reset. Start the server to reseed.');
