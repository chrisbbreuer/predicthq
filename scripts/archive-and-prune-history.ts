#!/usr/bin/env bun
/**
 * Weekly archive-and-prune retention job for PredictHQ's append-only
 * PostgreSQL 19 history tables.
 *
 * For each configured table:
 *   1. Counts rows older than `--days` (default: 90).
 *   2. Exports them via `COPY (...) TO STDOUT WITH (FORMAT csv, HEADER true)`
 *      streamed through `zstd -T0 -3`.
 *   3. Uploads the compressed archive to S3 (`ARCHIVE_S3_BUCKET`) and verifies
 *      upload success BEFORE deleting a single row.
 *   4. Deletes archived rows in bounded 50,000-row batches so concurrent
 *      readers/writers and autovacuum are never stalled by long locks.
 *
 * Pair with PostgreSQL 19's weekly `REPACK (CONCURRENTLY, ANALYZE)` to reclaim
 * heap/index disk space online immediately afterward.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

interface RetentionSpec {
  table: string
  timeCol: string
}

const TABLES: RetentionSpec[] = [
  { table: 'odds_snapshots', timeCol: 'created_at' },
  { table: 'market_trades', timeCol: 'created_at' },
  { table: 'ingest_runs', timeCol: 'created_at' },
  { table: 'team_injuries', timeCol: 'created_at' },
  { table: 'team_standings', timeCol: 'created_at' },
  { table: 'team_injury_reports', timeCol: 'created_at' },
]

const args = new Set(process.argv.slice(2))
const dryRun = args.has('--dry-run')
const daysArg = process.argv.slice(2).find(a => a.startsWith('--days='))
const retentionDays = Math.max(14, Number(daysArg?.split('=')[1] ?? process.env.RETENTION_DAYS ?? 90))
const batchSize = Math.max(1000, Number(process.env.RETENTION_BATCH_SIZE ?? 50_000))
const pgDb = process.env.PGDATABASE || 'predicthq'
const psqlBin = process.env.PSQL_BIN || '/usr/local/bin/psql'
const bucket = process.env.ARCHIVE_S3_BUCKET || 'hq-production-backups-703490717390'
const hostPrefix = process.env.ARCHIVE_HOST_PREFIX || 'stacks-production-app'
const useInstanceProfile = process.env.ARCHIVE_USE_IMDS === 'true'

const cutoffIso = new Date(Date.now() - retentionDays * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
const dayTag = new Date().toISOString().slice(0, 10)

async function psqlScalar(sql: string): Promise<string> {
  const proc = Bun.spawn(['sudo', '-u', 'postgres', psqlBin, '-d', pgDb, '-tAc', sql], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  if (await proc.exited !== 0)
    throw new Error(`psql failed: ${err.trim()}`)
  return out.trim()
}

console.log(`[predicthq-retention] db=${pgDb} cutoff=${cutoffIso} (${retentionDays}d) dryRun=${dryRun}`)

let totalArchived = 0
let totalDeleted = 0

for (const { table, timeCol } of TABLES) {
  const count = Number(await psqlScalar(`SELECT count(*) FROM "${table}" WHERE "${timeCol}" < '${cutoffIso}';`))
  console.log(`  ${table.padEnd(22)} eligible=${count.toLocaleString()} rows (< ${cutoffIso})`)
  if (count === 0 || dryRun)
    continue

  const maxId = Number(await psqlScalar(`SELECT COALESCE(MAX(id), 0) FROM "${table}" WHERE "${timeCol}" < '${cutoffIso}';`))
  if (!Number.isFinite(maxId) || maxId <= 0)
    continue

  const tmp = await mkdtemp('/tmp/predicthq-ret-')
  const archiveFile = join(tmp, `${table}-${dayTag}-upto-${maxId}.csv.zst`)
  try {
    // 1. Stream COPY -> zstd
    const copySql = `COPY (SELECT * FROM "${table}" WHERE "${timeCol}" < '${cutoffIso}' AND id <= ${maxId} ORDER BY id) TO STDOUT WITH (FORMAT csv, HEADER true)`
    const exportProc = Bun.spawn(
      ['sh', '-c', `sudo -u postgres "$1" -d "$2" -c "$3" | zstd -T0 -3 -q -f -o "$4"`, '_', psqlBin, pgDb, copySql, archiveFile],
      { stdout: 'ignore', stderr: 'pipe' },
    )
    const expErr = await new Response(exportProc.stderr).text()
    if (await exportProc.exited !== 0)
      throw new Error(`export failed for ${table}: ${expErr.trim()}`)

    // 2. Upload to S3 via ts-backups (must succeed before deleting any row!)
    const { uploadToS3 } = await import('/opt/ts-backups/dist/index.js')
    const upload = await uploadToS3(
      {
        type: 's3',
        bucket,
        prefix: `releases-archive/${hostPrefix}/predicthq-history/${table}`,
        region: 'us-east-1',
        useInstanceProfile,
        optional: false,
      },
      archiveFile,
      false,
    )
    if (!upload.success)
      throw new Error(`S3 upload failed for ${table}: ${upload.error}`)

    totalArchived += count
    console.log(`    archived ${count.toLocaleString()} rows -> ${upload.target} (${((upload.bytes ?? 0) / 1024 / 1024).toFixed(2)} MB)`)

    // 3. Delete in bounded chunks
    let deleted = 0
    while (true) {
      const delCount = Number(await psqlScalar(`
        WITH doomed AS (
          SELECT id FROM "${table}" WHERE "${timeCol}" < '${cutoffIso}' AND id <= ${maxId} LIMIT ${batchSize}
        )
        DELETE FROM "${table}" WHERE id IN (SELECT id FROM doomed);
        SELECT 0;
      `).catch(() => '0'))
      const rem = Number(await psqlScalar(`SELECT count(*) FROM (SELECT 1 FROM "${table}" WHERE "${timeCol}" < '${cutoffIso}' AND id <= ${maxId} LIMIT 1) s;`))
      deleted += delCount
      if (rem === 0)
        break
    }
    totalDeleted += count
    console.log(`    pruned ${count.toLocaleString()} archived rows from ${table}`)
  }
  finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

console.log(JSON.stringify({ db: pgDb, cutoff: cutoffIso, dryRun, totalArchived, totalDeleted }))
