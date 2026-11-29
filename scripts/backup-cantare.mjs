import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backupRoot = path.resolve(process.env.CANTARE_BACKUP_DIR || path.join(projectRoot, 'backups'));
const timestamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
const backupDir = path.join(backupRoot, `cantare-${timestamp}`);
const databaseDir = path.join(backupDir, 'database');
const audioDir = path.join(backupDir, 'audio', 'objects');
const codeDir = path.join(backupDir, 'code');
const pgBin = process.env.PG_BIN_DIR || 'C:\\Program Files\\PostgreSQL\\18\\bin';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Required environment variable ${name} is not set.`);
  return value;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed with exit code ${result.status}.`);
}

function pgEnvironment() {
  const db = new URL(required('DATABASE_URL'));
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.CANTARE_AUTH_SECRET;
  delete env.RESEND_API_KEY;
  for (const name of Object.keys(env)) {
    if (name.startsWith('R2_')) delete env[name];
  }
  env.PGHOST = db.hostname;
  env.PGPORT = db.port || '5432';
  env.PGUSER = decodeURIComponent(db.username);
  env.PGPASSWORD = decodeURIComponent(db.password);
  env.PGDATABASE = decodeURIComponent(db.pathname.slice(1));
  const params = db.searchParams;
  env.PGSSLMODE = params.get('sslmode') || 'require';
  if (params.has('channel_binding')) env.PGCHANNELBINDING = params.get('channel_binding');
  if (params.has('options')) env.PGOPTIONS = params.get('options');
  return env;
}

async function copySourceSnapshot() {
  await mkdir(codeDir, { recursive: true });
  async function copyDirectory(from, to) {
    await mkdir(to, { recursive: true });
    const entries = await readdir(from, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name;
      if (['.git', '.next', '.vercel', 'node_modules', 'backups'].includes(name)) continue;
      if (name.startsWith('.env')) continue;
      if (name.endsWith('.tsbuildinfo')) continue;
      const source = path.join(from, name);
      const target = path.join(to, name);
      if (entry.isDirectory()) await copyDirectory(source, target);
      else if (entry.isFile()) {
        const contents = await readFile(source);
        await writeFile(target, contents);
      }
    }
  }
  await copyDirectory(projectRoot, codeDir);
}

async function makeGitBundle() {
  const bundlePath = path.join(backupDir, 'git-history.bundle');
  run('git', ['bundle', 'create', bundlePath, '--all']);
  return bundlePath;
}

async function dumpDatabase() {
  await mkdir(databaseDir, { recursive: true });
  const dumpPath = path.join(databaseDir, 'cantare.dump');
  const schemaPath = path.join(databaseDir, 'schema.sql');
  const env = pgEnvironment();
  run(path.join(pgBin, 'pg_dump.exe'), ['--format=custom', '--no-owner', '--no-privileges', '--file', dumpPath], { env });
  run(path.join(pgBin, 'pg_dump.exe'), ['--schema-only', '--no-owner', '--no-privileges', '--file', schemaPath], { env });
  const tableOutput = spawnSync(path.join(pgBin, 'psql.exe'), [
    '--no-psqlrc', '--tuples-only', '--no-align', '--command',
    "SELECT json_agg(table_name ORDER BY table_name)::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  ], { cwd: projectRoot, env, encoding: 'utf8', windowsHide: true });
  if (tableOutput.error) throw tableOutput.error;
  if (tableOutput.status !== 0) throw new Error('Could not list database tables after dumping.');
  const tables = JSON.parse(tableOutput.stdout.trim() || '[]');
  const verify = spawnSync(path.join(pgBin, 'pg_restore.exe'), ['--list', dumpPath], { cwd: projectRoot, encoding: 'utf8', windowsHide: true });
  if (verify.error) throw verify.error;
  if (verify.status !== 0 || !verify.stdout.includes('TABLE DATA')) throw new Error('Database dump verification failed.');
  return { tables, dumpPath, schemaPath };
}

function makeStorageClient() {
  const endpoint = process.env.R2_ENDPOINT?.trim() || `https://${required('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
  return new S3Client({
    endpoint,
    region: 'auto',
    forcePathStyle: true,
    credentials: {
      accessKeyId: required('R2_ACCESS_KEY_ID'),
      secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
    },
  });
}

async function downloadAudio() {
  await mkdir(audioDir, { recursive: true });
  const client = makeStorageClient();
  const bucket = process.env.R2_BUCKET_NAME?.trim() || process.env.R2_BUCKET?.trim() || 'cantare-audio';
  const objects = [];
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken }));
    for (const item of page.Contents ?? []) {
      if (!item.Key) continue;
      const objectPath = `${createHash('sha256').update(item.Key).digest('hex')}.blob`;
      const destination = path.join(audioDir, objectPath);
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: item.Key }));
      if (object.Body) await pipeline(object.Body, createWriteStream(destination));
      else await writeFile(destination, Buffer.alloc(0));
      const fileStat = await stat(destination);
      objects.push({
        key: item.Key,
        file: `objects/${objectPath}`,
        size: fileStat.size,
        contentType: object.ContentType ?? null,
        etag: item.ETag ?? null,
        lastModified: item.LastModified?.toISOString() ?? null,
      });
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  await writeFile(path.join(backupDir, 'audio', 'manifest.json'), `${JSON.stringify({ bucket, objectCount: objects.length, objects }, null, 2)}\n`);
  return objects;
}

async function checksums() {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile() && path.basename(fullPath) !== 'checksums.sha256') {
        const bytes = await readFile(fullPath);
        files.push(`${createHash('sha256').update(bytes).digest('hex')}  ${path.relative(backupDir, fullPath).replaceAll('\\', '/')}`);
      }
    }
  }
  await walk(backupDir);
  await writeFile(path.join(backupDir, 'checksums.sha256'), `${files.sort().join('\n')}\n`);
  return files.length;
}

async function main() {
  await mkdir(backupRoot, { recursive: true });
  await mkdir(backupDir, { recursive: false });
  console.log(`Creating backup at ${backupDir}`);
  await copySourceSnapshot();
  await makeGitBundle();
  const database = await dumpDatabase();
  const audio = await downloadAudio();
  await writeFile(path.join(backupDir, 'RESTORE.md'), `# Cantare backup\n\n- Restore the PostgreSQL custom archive \`database/cantare.dump\` into an empty PostgreSQL database with \`pg_restore --no-owner --no-privileges --dbname=\"<target PostgreSQL connection string>\" database/cantare.dump\`. The matching schema is also in \`database/schema.sql\`.\n- Audio objects are under \`audio/objects\`. Use \`audio/manifest.json\` to map files to their original object keys and content types.\n- The source snapshot is in \`code/\`. Git refs and history are in \`git-history.bundle\`; uncommitted and untracked files are preserved in the source snapshot. Local environment files and generated dependencies are excluded.\n- Verify files with \`sha256sum -c checksums.sha256\` or an equivalent SHA-256 checker.\n\nCreated ${new Date().toISOString()}. Keep a copy on storage separate from the project disk to protect against device failure.\n`);
  const checksumCount = await checksums();
  const summary = {
    createdAt: new Date().toISOString(),
    project: 'Cantare',
    backupDirectory: backupDir,
    database: {
      format: 'PostgreSQL custom archive; restore with pg_restore',
      file: 'database/cantare.dump',
      schemaFile: 'database/schema.sql',
      publicTableCount: database.tables.length,
      tables: database.tables,
    },
    audio: { bucket: process.env.R2_BUCKET_NAME?.trim() || process.env.R2_BUCKET?.trim() || 'cantare-audio', objectCount: audio.length },
    code: { directory: 'code', gitHistoryBundle: 'git-history.bundle', localEnvironmentFilesExcluded: true },
    checksumCount,
  };
  await writeFile(path.join(backupDir, 'backup-manifest.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const manifestHash = createHash('sha256').update(await readFile(path.join(backupDir, 'backup-manifest.json'))).digest('hex');
  await writeFile(path.join(backupDir, 'checksums.sha256'), `${(await readFile(path.join(backupDir, 'checksums.sha256'), 'utf8')).trimEnd()}\n${manifestHash}  backup-manifest.json\n`);
  console.log(`Backup complete: ${database.tables.length} public database tables, ${audio.length} audio objects, ${checksumCount} checksummed files.`);
}

main().catch((error) => {
  console.error(`Backup failed: ${error.message}`);
  process.exitCode = 1;
});
