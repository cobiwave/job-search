import { createDb, migrateDb } from '../db/client.js';

await migrateDb(createDb());
console.log('Migraciones aplicadas.');
