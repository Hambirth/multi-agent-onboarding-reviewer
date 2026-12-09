import { config } from '../config.js';
import { seedDatabase } from './seed.js';
import { openDatabase } from './sqlite.js';

const database = openDatabase(config.SQLITE_PATH);
try {
  const inserted = seedDatabase(database);
  console.log(`Inserted ${inserted} synthetic onboarding case(s) into ${config.SQLITE_PATH}.`);
} finally {
  database.close();
}
