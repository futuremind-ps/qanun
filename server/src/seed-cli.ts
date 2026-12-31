import { join } from 'node:path';
import { openDb } from './db.js';
import { seedDemo } from './seed.js';

const db = openDb(process.env.DATABASE_PATH || join('data', 'qanun.db'));
console.log(seedDemo(db) ? '[qanun] fictional demo seeded' : '[qanun] database not empty — seed skipped');
