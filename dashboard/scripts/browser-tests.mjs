// Runs the browser suite in shards side by side, each with its own MongoDB and its own server.
//   npm run test:browser                     whole suite
//   npm run test:browser -- map-full smoke   any `playwright test` arguments
// Needs mongod 7 on PATH, or MONGOD=/path/to/mongod. BROWSER_SHARDS overrides the shard count.
//
// Shards, not Playwright workers: specs share one database name, and the site caches results for a
// minute, so a spec can depend on the one before it. A shard keeps its specs in their usual order.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';

// A shard is a server, a database and a browser. Allow two cores and 2 GB of the machine for each.
const shards = Number(process.env.BROWSER_SHARDS)
  || Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2), Math.floor(totalmem() / 2 ** 31)));
const temp = mkdtempSync(join(tmpdir(), 'browser-tests-'));
const reports = join(temp, 'reports');
const children = new Set();

function start(command, args, env = {}, stdio = 'ignore') {
  const child = spawn(command, args, { stdio: ['ignore', stdio, 'inherit'], env: { ...process.env, ...env } });
  children.add(child);
  child.done = new Promise((resolve, reject) => child.once('error', reject)
    .once('exit', code => { children.delete(child); resolve(code ?? 1); }));
  child.done.catch(() => children.delete(child));
  return child;
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject)
    .listen(0, () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

async function database(index) {
  const port = await freePort();
  const dbpath = join(temp, 'db' + index);
  mkdirSync(dbpath);
  const mongod = start(process.env.MONGOD || 'mongod', ['--dbpath', dbpath, '--port', port, '--bind_ip', '127.0.0.1',
    '--replSet', 'rs0', '--wiredTigerCacheSizeGB', '0.25']);
  const ready = (async () => {
    // The app uses transactions, which need a replica set.
    const client = await MongoClient.connect(`mongodb://127.0.0.1:${port}/?directConnection=true`);
    const admin = client.db('admin');
    await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
    while (!(await admin.command({ hello: 1 })).isWritablePrimary) await new Promise(r => setTimeout(r, 100));
    await client.close();
  })();
  await Promise.race([ready, mongod.done.then(
    () => { throw new Error('mongod stopped before it was ready.'); },
    () => { throw new Error('mongod was not found. Install MongoDB 7, or set MONGOD=/path/to/mongod.'); })]);
  return `mongodb://127.0.0.1:${port}/immo?replicaSet=rs0`;
}

const stop = () => { for (const child of children) child.kill('SIGTERM'); };
process.on('SIGINT', stop).on('SIGTERM', stop);
try {
  const uris = await Promise.all(Array.from({ length: shards }, (_, i) => database(i)));
  // A shard with no tests passes, so catch a mistyped spec name here.
  const args = process.argv.slice(2);
  if (await start('npx', ['playwright', 'test', ...args, '--list'], { MONGODB_URI: uris[0] }).done) throw new Error('Playwright found no tests to run.');
  // Next keeps cached query results across builds. Homes from an earlier run would be prerendered into every shard.
  rmSync('.next/cache/fetch-cache', { recursive: true, force: true });
  // Pages are prerendered differently without a database.
  if (await start('npm', ['run', 'build'], { MONGODB_URI: uris[0] }).done) throw new Error('The dashboard did not build.');
  const codes = await Promise.all(uris.map(async (uri, i) => {
    // Inside dashboard/, so the server still finds node_modules. The next build clears it.
    const dist = `.next/shards/${i}`;
    for (const part of readdirSync('.next')) {
      if (part !== 'cache' && part !== 'shards') cpSync('.next/' + part, dist + '/' + part, { recursive: true });
    }
    return start('npx', ['playwright', 'test', ...args, `--shard=${i + 1}/${shards}`,
      '--reporter=blob', `--output=${join(temp, 'results' + i)}`],
    { MONGODB_URI: uri, PLAYWRIGHT_PORT: String(await freePort()), PLAYWRIGHT_SKIP_BUILD: '1', DASHBOARD_DIST_DIR: dist,
      PLAYWRIGHT_BLOB_OUTPUT_FILE: join(reports, i + '.zip') }).done;
  }));
  const merged = await start('npx', ['playwright', 'merge-reports', '--reporter=line', reports], {}, 'inherit').done;
  process.exitCode = codes.find(Boolean) || merged;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  const running = [...children].map(child => child.done.catch(() => {}));
  stop();
  await Promise.all(running);
  rmSync(temp, { recursive: true, force: true });
}
