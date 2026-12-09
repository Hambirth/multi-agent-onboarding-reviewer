import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { config } from './config.js';
import { openDatabase } from './database/sqlite.js';

const database = openDatabase(config.SQLITE_PATH);
const frontendDirectory = fileURLToPath(new URL('../../frontend/dist/', import.meta.url));
const server = createApp(database, frontendDirectory).listen(config.PORT, '127.0.0.1', () => {
  console.log(`Listening on http://127.0.0.1:${config.PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => database.close());
  });
}
