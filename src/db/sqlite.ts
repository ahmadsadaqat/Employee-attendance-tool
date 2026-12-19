import DatabaseDriver from 'better-sqlite3'
import path from 'node:path'
import fs from 'node:fs'

export type Attendance = {
  id?: number
  device_id: number
  employee_id: string
  timestamp: string // ISO
  status: 'IN' | 'OUT'
  synced: 0 | 1 | 2 | 3 | 4 // 0=pending, 1=synced, 2=duplicate, 3=error, 4=double-punch (ignored)
  sync_error?: string | null
}

export type UnclassifiedPunch = {
  employee_id: string
  timestamp: string
  punch_code: number
}

export type AccessLog = { id: number; device_id: number } & (
  | (Attendance & { punch_code: null })
  | (UnclassifiedPunch & { status: 'UNCLASSIFIED'; synced: null; sync_error: null })
)

export type Device = {
  id?: number
  name: string
  ip: string
  wifi_ip?: string | null // Local connection override. ERPNext identifies devices by ip:port.
  serial_number?: string | null
  port: number
  location?: string | null // Human-readable location (e.g., "Building A, Floor 1")
  comm_key?: string | null
  use_udp?: number // 0 or 1
  instance_url?: string // Scoped to ERP instance
  latitude?: number | null
  longitude?: number | null
}

export class Database {
  private static db: DatabaseDriver.Database
  private static dbPath: string

  static async init(storagePath: string, currentInstanceUrl?: string) {
    const dataDir = storagePath
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })

    this.dbPath = path.join(dataDir, 'attendance.db')
    this.db = new DatabaseDriver(this.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        ip TEXT NOT NULL,
        wifi_ip TEXT,
        serial_number TEXT,
        port INTEGER NOT NULL DEFAULT 4370,
        comm_key TEXT,
        use_udp INTEGER NOT NULL DEFAULT 0,
        instance_url TEXT,
        latitude REAL,
        longitude REAL
      );
      CREATE TABLE IF NOT EXISTS attendance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        employee_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status in ('IN','OUT')),
        synced INTEGER NOT NULL DEFAULT 0,
        sync_error TEXT,
        FOREIGN KEY(device_id) REFERENCES devices(id)
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_synced ON attendance(synced);
      CREATE INDEX IF NOT EXISTS idx_attendance_timestamp ON attendance(timestamp);
    `)

    // Migration: Fix duplicate log issue
    // Step 1: Drop old index (that included 'status')
    try {
      this.db.exec('DROP INDEX IF EXISTS idx_attendance_dedupe')
      console.log('Migration: Dropped old dedupe index')
    } catch (e) {
      console.warn('Migration: Could not drop old index', e)
    }

    // Step 2: Delete duplicates FIRST (keep only the first one per device_id, employee_id, timestamp)
    try {
      const info = this.db
        .prepare(
          `
        DELETE FROM attendance
        WHERE id NOT IN (
          SELECT MIN(id) FROM attendance
          GROUP BY device_id, employee_id, timestamp
        )
      `,
        )
        .run()
      console.log(
        `Migration: Removed ${info.changes} duplicate attendance entries.`,
      )
    } catch (e) {
      console.warn('Migration: Could not clean duplicates', e)
    }

    // Step 3: NOW create the unique index (will succeed since duplicates are gone)
    try {
      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_dedupe
          ON attendance(device_id, employee_id, timestamp)
      `)
      console.log('Migration: Created new dedupe index (without status)')
    } catch (e) {
      console.error('Migration: FAILED to create unique index!', e)
    }

    // Backfill columns for older DBs
    try {
      const cols = this.db
        .prepare("PRAGMA table_info('devices')")
        .all() as any[]
      const names = cols.map((c) => c.name)

      if (!names.includes('wifi_ip')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN wifi_ip TEXT')
      }
      if (!names.includes('serial_number')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN serial_number TEXT')
      }
      if (!names.includes('comm_key')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN comm_key TEXT')
      }
      if (!names.includes('use_udp')) {
        this.db.exec(
          'ALTER TABLE devices ADD COLUMN use_udp INTEGER NOT NULL DEFAULT 0',
        )
      }
      if (!names.includes('instance_url')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN instance_url TEXT')
        // Backfill existing devices to current URL if provided, assuming they belong to the first-seen instance
        if (currentInstanceUrl) {
          this.db
            .prepare(
              'UPDATE devices SET instance_url = ? WHERE instance_url IS NULL',
            )
            .run(currentInstanceUrl)
        }
      }
      // Phase 15: Add location column for human-readable device location
      if (!names.includes('location')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN location TEXT')
        console.log('Migration: Added location column to devices table')
      }
      // Phase 16: Add latitude/longitude for frappe geofencing override
      if (!names.includes('latitude')) {
        this.db.exec('ALTER TABLE devices ADD COLUMN latitude REAL')
        this.db.exec('ALTER TABLE devices ADD COLUMN longitude REAL')
        console.log('Migration: Added latitude/longitude columns to devices table')
      }
    } catch {}

    // Store the backend rejection reason for existing databases.
    try {
      const attendanceColumns = this.db
        .prepare("PRAGMA table_info('attendance')")
        .all() as any[]
      if (!attendanceColumns.some((column) => column.name === 'sync_error')) {
        this.db.exec('ALTER TABLE attendance ADD COLUMN sync_error TEXT')
        console.log('Migration: Added sync_error column to attendance table')
      }
    } catch (error) {
      console.warn('Migration: Could not add sync_error column', error)
    }

    this.initAccessLogs()
  }

  private static initAccessLogs() {
    // Keep raw punches outside attendance so a retry or bulk resync can never
    // assign them a direction or submit them to ERPNext. Negative IDs identify
    // their rows in the combined, read-only list without colliding with attendance.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS unclassified_punches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        employee_id TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        punch_code INTEGER NOT NULL,
        occurrence INTEGER NOT NULL,
        UNIQUE(device_id, employee_id, timestamp, punch_code, occurrence)
      );
      CREATE INDEX IF NOT EXISTS idx_unclassified_timestamp ON unclassified_punches(timestamp);
      CREATE TEMP VIEW access_logs AS
        SELECT id, device_id, employee_id, timestamp, status, synced, sync_error, NULL AS punch_code
        FROM attendance
        UNION ALL
        SELECT -id, device_id, employee_id, timestamp, 'UNCLASSIFIED', NULL, NULL, punch_code
        FROM unclassified_punches;
    `)
  }

  static saveUnclassifiedPunches(deviceId: number, punches: UnclassifiedPunch[]) {
    if (!punches.length) return 0
    const insert = this.db.prepare(`
      INSERT INTO unclassified_punches (device_id, employee_id, timestamp, punch_code, occurrence)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(device_id, employee_id, timestamp, punch_code, occurrence) DO NOTHING
    `)
    // A full device download can contain multiple punches in the same second.
    // Preserve their multiplicity without duplicating them on the next download.
    const occurrences = new Map<string, number>()
    return this.db.transaction(() => {
      let added = 0
      for (const { employee_id, timestamp, punch_code } of punches) {
        const key = JSON.stringify([employee_id, timestamp, punch_code])
        const occurrence = (occurrences.get(key) ?? 0) + 1
        occurrences.set(key, occurrence)
        added += insert.run(deviceId, employee_id, timestamp, punch_code, occurrence).changes
      }
      return added
    })()
  }

  static insertDevice(device: Device) {
    const stmt = this.db.prepare(
      'INSERT INTO devices (id, name, ip, port, location, comm_key, use_udp, instance_url, latitude, longitude, wifi_ip, serial_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const info = stmt.run(
      device.id ?? null,
      device.name,
      device.ip,
      device.port,
      device.location ?? null,
      device.comm_key ?? null,
      device.use_udp ?? 0,
      device.instance_url ?? null,
      device.latitude ?? null,
      device.longitude ?? null,
      device.wifi_ip ?? null,
      device.serial_number ?? null,
    )
    return info.lastInsertRowid as number
  }

  static listDevices(instanceUrl?: string): Device[] {
    if (instanceUrl) {
      return this.db
        .prepare('SELECT * FROM devices WHERE instance_url = ?')
        .all(instanceUrl) as Device[]
    }
    return this.db.prepare('SELECT * FROM devices').all() as Device[]
  }

  static getDeviceByIpPort(
    ip: string,
    port: number,
    instanceUrl?: string,
  ): Device | undefined {
    // If instanceUrl is provided, ensure we pick the one matching it (allowing same IP for different instances conceptually, though rare locally)
    let sql = 'SELECT * FROM devices WHERE ip=? AND port=?'
    const args: any[] = [ip, port]

    if (instanceUrl) {
      sql += ' AND instance_url = ?'
      args.push(instanceUrl)
    }

    return this.db.prepare(sql).get(...args) as Device | undefined
  }

  static ensureDevice(
    name: string,
    ip: string,
    port: number,
    location?: string | null, // Human-readable location
    comm_key?: string | null,
    use_udp?: number,
    instanceUrl?: string,
    preferredId?: number,
    latitude?: number | null,
    longitude?: number | null,
  ): number {
    // 1. Check by ID first if restoring
    if (preferredId) {
      const byId = this.getDeviceById(preferredId)
      if (byId) {
        this.updateDevice(byId.id!, {
          name,
          location: location ?? byId.location ?? null,
          comm_key: comm_key ?? byId.comm_key ?? null,
          use_udp: use_udp ?? byId.use_udp ?? 0,
          latitude: latitude !== undefined ? latitude : byId.latitude,
          longitude: longitude !== undefined ? longitude : byId.longitude,
        })
        return byId.id!
      }
    }

    // 2. Fallback to check by IP/Port
    const existing = this.getDeviceByIpPort(ip, port, instanceUrl)
    if (existing?.id) {
      // If we found by IP but we have a preferred ID that DOESNT match, we have a conflict.
      // E.g. Cloud says {id: 11, ip: 10.0.0.5} but Local says {id: 5, ip: 10.0.0.5}.
      // In this case, we update the local one to match cloud's data, but we can't easily change ID if there are FKs.
      // For now, return existing ID to be safe, unless we force re-insert (delete old one?).
      // Let's stick to returning existing ID to align with "Sync".

      this.updateDevice(existing.id, {
        name,
        location: location ?? existing.location ?? null,
        comm_key: comm_key ?? existing.comm_key ?? null,
        use_udp: use_udp ?? existing.use_udp ?? 0,
        latitude: latitude !== undefined ? latitude : existing.latitude,
        longitude: longitude !== undefined ? longitude : existing.longitude,
        // Don't change instance_url implicitly
      })
      return existing.id
    }

    // 3. Insert new
    return this.insertDevice({
      id: preferredId,
      name,
      ip,
      port,
      location: location ?? null,
      comm_key: comm_key ?? null,
      use_udp: use_udp ?? 0,
      instance_url: instanceUrl,
      latitude: latitude ?? null,
      longitude: longitude ?? null,
    })
  }

  static getDeviceById(id: number): Device | undefined {
    return this.db.prepare('SELECT * FROM devices WHERE id=?').get(id) as
      | Device
      | undefined
  }

  static deleteOldLogs(days: number, instanceUrl?: string): number {
    return this.deleteAccessLogs(instanceUrl, { olderThanDays: days })
  }

  static clearAllLogs(instanceUrl?: string): number {
    return this.deleteAccessLogs(instanceUrl, { all: true })
  }

  private static deleteAccessLogs(
    instanceUrl: string | undefined,
    filter: { all: true } | { olderThanDays: number } | { ids: number[] },
  ) {
    const scope = instanceUrl
      ? ' AND device_id IN (SELECT id FROM devices WHERE instance_url = ?)'
      : ''
    const scopeParams = instanceUrl ? [instanceUrl] : []
    return this.db.transaction(() => {
      let deleted = 0
      for (const table of ['attendance', 'unclassified_punches']) {
        const sql = `DELETE FROM ${table} WHERE 1=1${scope}`
        if ('ids' in filter) {
          const remove = this.db.prepare(sql + ' AND id = ?')
          for (const id of new Set(filter.ids)) {
            if (!Number.isSafeInteger(id) || id === 0) continue
            if ((id < 0) !== (table === 'unclassified_punches')) continue
            deleted += remove.run(...scopeParams, Math.abs(id)).changes
          }
        } else if ('olderThanDays' in filter) {
          deleted += this.db.prepare(sql + " AND timestamp < date('now', '-' || ? || ' days')")
            .run(...scopeParams, filter.olderThanDays).changes
        } else {
          deleted += this.db.prepare(sql).run(...scopeParams).changes
        }
      }
      return deleted
    })()
  }

  static deleteAttendance(ids: number[], instanceUrl?: string): number {
    return this.deleteAccessLogs(instanceUrl, { ids })
  }

  static deleteDevice(id: number) {
    // Remove dependent attendance rows first to satisfy FK constraint
    this.db.prepare('DELETE FROM attendance WHERE device_id=?').run(id)
    this.db.prepare('DELETE FROM devices WHERE id=?').run(id)
  }

  static insertAttendance(a: Attendance): { id: number; inserted: boolean } {
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO attendance (device_id, employee_id, timestamp, status, synced) VALUES (?, ?, ?, ?, ?)',
    )
    const info = stmt.run(
      a.device_id,
      a.employee_id,
      a.timestamp,
      a.status,
      a.synced ?? 0,
    )
    // info.changes is 1 if a row was inserted, 0 if ignored (duplicate)
    return {
      id: info.lastInsertRowid as number,
      inserted: info.changes > 0,
    }
  }

  static markSynced(ids: number[]) {
    if (!ids.length) return
    const stmt = this.db.prepare(
      'UPDATE attendance SET synced=1, sync_error=NULL WHERE id=?',
    )
    const tx = this.db.transaction((rows: number[]) =>
      rows.forEach((id) => stmt.run(id)),
    )
    tx(ids)
  }

  static resetSyncStatus(ids: number[]) {
    if (!ids.length) return
    const stmt = this.db.prepare(
      'UPDATE attendance SET synced=0, sync_error=NULL WHERE id=?',
    )
    const tx = this.db.transaction((rows: number[]) =>
      rows.forEach((id) => stmt.run(id)),
    )
    tx(ids)
  }

  static resetSyncStatusByDate(startDate: string, endDate: string) {
    // startDate and endDate may have T separator, normalize for comparison
    const startISO = startDate.includes('T')
      ? startDate.replace('T', ' ')
      : `${startDate} 00:00:00`
    const endISO = endDate.includes('T')
      ? endDate.replace('T', ' ')
      : `${endDate} 23:59:59`

    // Debug: show sample timestamps from DB to understand format
    const sample = this.db
      .prepare('SELECT timestamp FROM attendance LIMIT 3')
      .all() as { timestamp: string }[]
    console.log(
      'Resync: Sample timestamps from DB:',
      sample.map((s) => s.timestamp),
    )
    console.log(`Resync: Resetting logs from "${startISO}" to "${endISO}"`)

    // Use datetime() function for proper comparison regardless of format
    const result = this.db
      .prepare(
        `
        UPDATE attendance
        SET synced=0, sync_error=NULL
        WHERE datetime(timestamp) >= datetime(?)
          AND datetime(timestamp) <= datetime(?)
      `,
      )
      .run(startISO, endISO)

    console.log(`Resync: Updated ${result.changes} logs`)
    return result
  }

  // Mark logs as duplicate (synced=2) - these won't be retried
  static markDuplicate(ids: number[]) {
    if (!ids.length) return
    const stmt = this.db.prepare(
      'UPDATE attendance SET synced=2, sync_error=NULL WHERE id=?',
    )
    const tx = this.db.transaction((rows: number[]) =>
      rows.forEach((id) => stmt.run(id)),
    )
    tx(ids)
  }

  // Mark logs as error (synced=3) - employee not found, etc.
  static markError(
    ids: number[],
    errorDetails: Record<string, string> = {},
  ) {
    if (!ids.length) return
    const stmt = this.db.prepare(
      'UPDATE attendance SET synced=3, sync_error=? WHERE id=?',
    )
    const tx = this.db.transaction((rows: number[]) =>
      rows.forEach((id) =>
        stmt.run(
          errorDetails[String(id)] || 'ERPNext rejected this check-in.',
          id,
        ),
      ),
    )
    tx(ids)
  }

  // Mark logs as double-punch (synced=4) - rapid successive punches ignored
  static markDoublePunch(ids: number[]) {
    if (!ids.length) return
    const stmt = this.db.prepare(
      'UPDATE attendance SET synced=4, sync_error=NULL WHERE id=?',
    )
    const tx = this.db.transaction((rows: number[]) =>
      rows.forEach((id) => stmt.run(id)),
    )
    tx(ids)
  }

  static getUnsynced(
    limit = 100,
    instanceUrl?: string,
  ): Attendance[] & { id: number }[] {
    if (instanceUrl) {
      return this.db
        .prepare(
          `
            SELECT a.* FROM attendance a
            JOIN devices d ON a.device_id = d.id
            WHERE a.synced=0 AND d.instance_url = ?
            ORDER BY a.timestamp ASC
            LIMIT ?
        `,
        )
        .all(instanceUrl, limit) as any
    }
    return this.db
      .prepare(
        'SELECT * FROM attendance WHERE synced=0 ORDER BY timestamp ASC LIMIT ?',
      )
      .all(limit) as any
  }

  static getUnsyncedByIds(ids: number[], instanceUrl?: string) {
    const validIds = Array.from(
      new Set(ids.filter((id) => Number.isInteger(id) && id > 0)),
    )
    if (!validIds.length) return []

    const placeholders = validIds.map(() => '?').join(', ')
    if (instanceUrl) {
      return this.db
        .prepare(
          `
            SELECT a.* FROM attendance a
            JOIN devices d ON a.device_id = d.id
            WHERE a.synced=0
              AND d.instance_url = ?
              AND a.id IN (${placeholders})
            ORDER BY a.timestamp ASC
          `,
        )
        .all(instanceUrl, ...validIds) as Attendance[] & { id: number }[]
    }

    return this.db
      .prepare(
        `SELECT * FROM attendance
         WHERE synced=0 AND id IN (${placeholders})
         ORDER BY timestamp ASC`,
      )
      .all(...validIds) as Attendance[] & { id: number }[]
  }

  static getStats(instanceUrl?: string) {
    if (instanceUrl) {
      const total = this.db
        .prepare(
          'SELECT COUNT(a.id) as c FROM access_logs a JOIN devices d ON a.device_id = d.id WHERE d.instance_url = ?',
        )
        .get(instanceUrl) as any
      const unsynced = this.db
        .prepare(
          'SELECT COUNT(a.id) as c FROM attendance a JOIN devices d ON a.device_id = d.id WHERE a.synced=0 AND d.instance_url = ?',
        )
        .get(instanceUrl) as any
      const today = this.db
        .prepare(
          "SELECT COUNT(a.id) as c FROM access_logs a JOIN devices d ON a.device_id = d.id WHERE date(a.timestamp)=date('now') AND d.instance_url = ?",
        )
        .get(instanceUrl) as any
      return { total: total.c, unsynced: unsynced.c, today: today.c }
    }

    const total = this.db
      .prepare('SELECT COUNT(*) as c FROM access_logs')
      .get() as any
    const unsynced = this.db
      .prepare('SELECT COUNT(*) as c FROM attendance WHERE synced=0')
      .get() as any
    const today = this.db
      .prepare(
        "SELECT COUNT(*) as c FROM access_logs WHERE date(timestamp)=date('now')",
      )
      .get() as any
    return { total: total.c, unsynced: unsynced.c, today: today.c }
  }

  static listAttendance(limit = 100, instanceUrl?: string) {
    const scope = instanceUrl
      ? 'WHERE device_id IN (SELECT id FROM devices WHERE instance_url = ?)'
      : ''
    return this.db.prepare(
      `SELECT * FROM access_logs ${scope} ORDER BY timestamp DESC, id DESC LIMIT ?`,
    ).all(...(instanceUrl ? [instanceUrl, limit] : [limit])) as AccessLog[]
  }

  static getLastLog(employeeId: string): Attendance | undefined {
    return this.db
      .prepare(
        'SELECT * FROM attendance WHERE employee_id = ? ORDER BY timestamp DESC LIMIT 1',
      )
      .get(employeeId) as Attendance | undefined
  }

  static getLogByEmployeeAndTimestamp(
    employeeId: string,
    timestamp: string,
  ): Attendance | undefined {
    return this.db
      .prepare(
        'SELECT * FROM attendance WHERE employee_id = ? AND timestamp = ? LIMIT 1',
      )
      .get(employeeId, timestamp) as Attendance | undefined
  }

  static listAttendanceByDevice(deviceId: number, limit = 100) {
    return this.db
      .prepare(
        'SELECT * FROM access_logs WHERE device_id=? ORDER BY timestamp DESC, id DESC LIMIT ?',
      )
      .all(deviceId, limit) as AccessLog[]
  }

  static updateDevice(
    id: number,
    fields: Partial<Omit<Device, 'id' | 'ip' | 'port' | 'instance_url'>>,
  ) {
    const sets: string[] = []
    const values: any[] = []
    if (fields.name !== undefined) {
      sets.push('name=?')
      values.push(fields.name)
    }
    if (fields.wifi_ip !== undefined) {
      sets.push('wifi_ip=?')
      values.push(fields.wifi_ip)
    }
    if (fields.serial_number !== undefined) {
      sets.push('serial_number=?')
      values.push(fields.serial_number)
    }
    if (fields.location !== undefined) {
      sets.push('location=?')
      values.push(fields.location)
    }
    if (fields.comm_key !== undefined) {
      sets.push('comm_key=?')
      values.push(fields.comm_key)
    }
    if (fields.use_udp !== undefined) {
      sets.push('use_udp=?')
      values.push(fields.use_udp)
    }
    if (fields.latitude !== undefined) {
      sets.push('latitude=?')
      values.push(fields.latitude)
    }
    if (fields.longitude !== undefined) {
      sets.push('longitude=?')
      values.push(fields.longitude)
    }
    if (!sets.length) return
    values.push(id)
    const sql = `UPDATE devices SET ${sets.join(', ')} WHERE id=?`
    this.db.prepare(sql).run(...values)
  }
}
