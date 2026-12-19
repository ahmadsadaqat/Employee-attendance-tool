import { isWithinLocalDateRange } from '../renderer/utils/date'
import { readVerifiedDevice } from './zk-reader'
import type { UnclassifiedPunch } from '../db/sqlite'

export function normalizeCommKey(value?: string | number | null): number {
  const normalized = String(value ?? '').trim()
  if (!normalized) return 0
  if (!/^\d{1,6}$/.test(normalized)) {
    throw new Error('Communication Key must contain 1 to 6 digits.')
  }

  const commKey = Number(normalized)
  if (!Number.isSafeInteger(commKey) || commKey < 0 || commKey > 999999) {
    throw new Error('Communication Key must be between 0 and 999999.')
  }
  return commKey
}

function getDeviceErrorMessage(error: any): string {
  return (
    error?.err?.message ||
    error?.message ||
    (typeof error === 'string' ? error : '') ||
    'Unknown device error'
  )
}

function isAuthenticationError(message: string): boolean {
  return /auth|unauth|autentic|comm(?:unication)?[ _-]?key/i.test(message)
}

// Newer readers authenticate the exact key text, including leading zeroes.
export function commKeyText(value?: string | number | null) {
  normalizeCommKey(value)
  return String(value ?? '').trim() || '0'
}

type Connection = {
  ip: string
  port?: number
  commKey?: string
  useUdp?: boolean
  serial?: string
}

type Punch = {
  deviceUserId: string
  recordTime: string | Date
  inOutStatus?: string | number
}

export function selectPunches(records: Punch[], startDate?: string, endDate?: string) {
  const logs: { employee_id: string; timestamp: string; status: 'IN' | 'OUT' }[] = []
  const unclassified: UnclassifiedPunch[] = []
  for (const record of records) {
    const timestamp = new Date(record.recordTime).toISOString()
    if (!isWithinLocalDateRange(timestamp, startDate, endDate)) continue
    const code = record.inOutStatus
    const direction = typeof code === 'string' && /^\d+$/.test(code) ? Number(code) : code
    // Keep events such as SenseFace code 255 visible without guessing a direction.
    if (typeof direction === 'number' && direction !== 0 && direction !== 1) {
      unclassified.push({ employee_id: String(record.deviceUserId), timestamp, punch_code: direction })
      continue
    }
    logs.push({
      employee_id: String(record.deviceUserId),
      timestamp,
      status: direction === 1 || direction === 'OUT' ? 'OUT' : 'IN',
    })
  }
  return { logs, fetched: records.length, unclassified }
}

export class ZKClient {
  static async testConnection(opts: Connection) {
    try {
      await this.read(opts, false)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: getDeviceErrorMessage(error) }
    }
  }

  static async fetchLogs(opts: Connection & { startDate?: string; endDate?: string }) {
    const records = await this.read(opts, true)
    return selectPunches(records, opts.startDate, opts.endDate)
  }

  private static async read(opts: Connection, download: boolean): Promise<Punch[]> {
    const { ip, port = 4370, commKey, useUdp, serial } = opts
    if (serial) {
      const rows = await readVerifiedDevice(ip, port, serial, commKeyText(commKey), download)
      return rows.map((row) => ({
        deviceUserId: row.user_id,
        recordTime: row.timestamp,
        inOutStatus: row.punch,
      }))
    }

    const ZKLib = require('node-zklib')
    const zk = new ZKLib(ip, port, 15000, 5000, normalizeCommKey(commKey))
    const failures: string[] = []
    for (const protocol of useUdp ? ['udp'] : ['tcp', 'udp']) {
      const transport = protocol === 'tcp' ? zk.zklibTcp : zk.zklibUdp
      let connected = false
      try {
        await transport.createSocket()
        await transport.connect()
        connected = true
        transport.is_connect = true
        zk.connectionType = protocol
        if (!download) return []
        const raw = await zk.getAttendances(() => {})
        if (raw?.err) throw raw.err
        const records = Array.isArray(raw) ? raw : raw?.data
        if (!Array.isArray(records)) throw new Error('Missing attendance data')
        return records
      } catch (error: any) {
        if (error?.code === 'ZK_6001') {
          throw new Error(
            `ZKTeco ${ip}:${port} returned 6001. Enter the terminal serial number and exact Communication Key in Device Settings to use the encrypted reader.`,
          )
        }
        const message = getDeviceErrorMessage(error)
        if (isAuthenticationError(message)) {
          throw new Error('Device authentication failed. Check the Communication Key in Device Settings.')
        }
        failures.push(`${protocol.toUpperCase()}: ${message}`)
      } finally {
        if (transport.socket) {
          try {
            if (connected) await transport.disconnect()
            else await transport.closeSocket()
          } catch {}
        }
      }
    }
    throw new Error(
      `Could not communicate with ${ip}:${port}. Check the active Ethernet or Wi-Fi IP and port. ${failures.join('; ')}`,
    )
  }
}
