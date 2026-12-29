import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from './app.ts';
import { createDb, migrate, type Db } from './db.ts';
import { env } from './env.ts';
import { hashPassword, newToken } from './secrets.ts';

/** The database container may still be starting. */
async function ready(db: Db): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await migrate(db);
    } catch (e) {
      if (attempt === 20) throw e;
      console.log(`Database not ready (${(e as Error).message}); retry ${attempt}/20`);
      await sleep(3000);
    }
  }
}

const db = createDb(env.databaseUrl);
await ready(db);

if (process.argv[2] === 'reset-password') {
  const password = newToken().slice(0, 16);
  const value = JSON.stringify(await hashPassword(password));
  await db.insertInto('settings').values({ name: 'password', value }).onDuplicateKeyUpdate({ value }).execute();
  await db.deleteFrom('sessions').execute();
  await db.destroy();
  console.log(`New password: ${password}`);
} else {
  const app = await createApp(db);
  await app.listen(env.port);
  console.log(`VisibleHound listening on :${env.port}`);
}
