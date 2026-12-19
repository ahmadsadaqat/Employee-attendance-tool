import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Database } from './sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('Offline SQLite Database Integration', () => {
  let testDataDir: string

  beforeAll(async () => {
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-db-test-'))
    await Database.init(testDataDir)
  })

  afterAll(() => {
    fs.rmSync(testDataDir, { recursive: true, force: true })
  })

  it('should insert and fetch a device correctly', () => {
    const deviceId = Database.ensureDevice(
      'Test Device',
      '192.168.1.100',
      4370,
      'Test Area',
      '0',
      0,
      'http://test-erp.com'
    )

    expect(deviceId).toBeGreaterThan(0)

    const devices = Database.listDevices('http://test-erp.com')
    expect(devices.length).toBe(1)
    expect(devices[0].name).toBe('Test Device')
    expect(devices[0].ip).toBe('192.168.1.100')
  })

  it('should strictly prevent duplicate exact punches', () => {
    const deviceId = Database.listDevices()[0].id!

    // First Punch - Should succeed
    const firstInsert = Database.insertAttendance({
      device_id: deviceId,
      employee_id: '1',
      timestamp: '2026-04-05T08:00:00Z',
      status: 'IN',
      synced: 0
    })
    expect(firstInsert.inserted).toBe(true)

    // Second Punch identical - Should fail insertion completely gracefully
    const duplicateInsert = Database.insertAttendance({
      device_id: deviceId,
      employee_id: '1',
      timestamp: '2026-04-05T08:00:00Z',
      status: 'IN',
      synced: 0
    })
    expect(duplicateInsert.inserted).toBe(false)
  })

  it('should fetch ONLY unsynced logs', () => {
    const deviceId = Database.listDevices()[0].id!

    // Insert a synced log
    Database.insertAttendance({
      device_id: deviceId,
      employee_id: '1',
      timestamp: '2026-04-05T17:00:00Z',
      status: 'OUT',
      synced: 1
    })

    // Insert an unsynced log
    const unsyncedLog = Database.insertAttendance({
      device_id: deviceId,
      employee_id: '99',
      timestamp: '2026-04-05T18:00:00Z',
      status: 'OUT',
      synced: 0
    })

    const unsynced = Database.getUnsynced(10)
    expect(unsynced.length).toBe(2)
    const emp99 = unsynced.find(u => u.employee_id === '99')
    expect(emp99).toBeDefined()
    expect(emp99!.synced).toBe(0)
    
    // Test transitioning to synced
    Database.markSynced(unsynced.map(u => u.id as number))
    
    const rechecked = Database.getUnsynced(10)
    expect(rechecked.length).toBe(0)
  })

  it('deletes only selected attendance logs', () => {
    const deviceId = Database.listDevices()[0].id!
    const first = Database.insertAttendance({
      device_id: deviceId,
      employee_id: 'delete-me',
      timestamp: '2026-10-22T08:00:00Z',
      status: 'IN',
      synced: 0,
    })
    const second = Database.insertAttendance({
      device_id: deviceId,
      employee_id: 'keep-me',
      timestamp: '2026-10-22T09:00:00Z',
      status: 'IN',
      synced: 0,
    })

    expect(Database.deleteAttendance([first.id], 'http://other-erp.com')).toBe(
      0,
    )
    expect(
      Database.listAttendance(100).some((log) => log.id === first.id),
    ).toBe(true)

    expect(
      Database.deleteAttendance([first.id], 'http://test-erp.com'),
    ).toBe(1)

    const remaining = Database.listAttendance(100)
    expect(remaining.some((log) => log.id === first.id)).toBe(false)
    expect(remaining.some((log) => log.id === second.id)).toBe(true)
  })

  it('stores and clears the ERPNext error for a log', () => {
    const deviceId = Database.listDevices()[0].id!
    const inserted = Database.insertAttendance({
      device_id: deviceId,
      employee_id: 'sync-error-test',
      timestamp: '2026-10-23T09:01:09Z',
      status: 'IN',
      synced: 0,
    })

    Database.markError([inserted.id], {
      [inserted.id]: 'Geofence validation failed',
    })
    const failed = Database.listAttendance(100).find(
      (log) => log.id === inserted.id,
    )
    expect(failed?.synced).toBe(3)
    expect(failed?.sync_error).toBe('Geofence validation failed')

    Database.resetSyncStatus([inserted.id])
    const reset = Database.listAttendance(100).find(
      (log) => log.id === inserted.id,
    )
    expect(reset?.synced).toBe(0)
    expect(reset?.sync_error).toBeNull()
  })

  it('returns only the selected pending logs for a targeted retry', () => {
    const deviceId = Database.listDevices()[0].id!
    const selected = Database.insertAttendance({
      device_id: deviceId,
      employee_id: 'selected-retry',
      timestamp: '2026-10-24T07:43:18Z',
      status: 'OUT',
      synced: 0,
    })
    const notSelected = Database.insertAttendance({
      device_id: deviceId,
      employee_id: 'other-pending',
      timestamp: '2026-10-24T07:47:38Z',
      status: 'OUT',
      synced: 0,
    })

    const selectedLogs = Database.getUnsyncedByIds(
      [selected.id],
      'http://test-erp.com',
    )

    expect(selectedLogs.map((log) => log.id)).toEqual([selected.id])
    expect(selectedLogs.some((log) => log.id === notSelected.id)).toBe(false)
    expect(
      Database.getUnsyncedByIds([selected.id], 'http://other-erp.com'),
    ).toEqual([])
  })

  it('updates device coordinates without deleting its attendance logs', () => {
    const device = Database.listDevices('http://test-erp.com')[0]
    const attendanceBefore = Database.listAttendanceByDevice(device.id!, 100)

    Database.updateDevice(device.id!, {
      location: 'Main Office',
      latitude: 0.001,
      longitude: 0.001,
    })

    const updated = Database.getDeviceById(device.id!)
    expect(updated?.location).toBe('Main Office')
    expect(updated?.latitude).toBe(0.001)
    expect(updated?.longitude).toBe(0.001)
    expect(Database.listAttendanceByDevice(device.id!, 100)).toHaveLength(
      attendanceBefore.length,
    )
  })

  it('retains serial and Wi-Fi settings when ERP refreshes the registered device', () => {
    const site = 'https://wifi.example'
    const id = Database.ensureDevice('Lobby', '192.0.2.15', 4370, null, '001234', 0, site)
    Database.updateDevice(id, { wifi_ip: '192.0.2.22', serial_number: 'TEST-01' })
    const refreshed = Database.ensureDevice('Lobby', '192.0.2.15', 4370, null, null, undefined, site)
    expect(refreshed).toBe(id)
    expect(Database.listDevices(site)).toMatchObject([{
      ip: '192.0.2.15', wifi_ip: '192.0.2.22', serial_number: 'TEST-01', comm_key: '001234',
    }])
    Database.updateDevice(id, { wifi_ip: null })
    expect(Database.getDeviceById(id)?.wifi_ip).toBeNull()
  })

  it('shows all unclassified punches locally without retrying or multiplying them', () => {
    const site = 'https://local-only.example'
    const device = Database.ensureDevice('Reader', '192.0.2.9', 4370, null, null, 0, site)
    const punch = { employee_id: '007', timestamp: '2026-12-14T03:00:00.000Z', punch_code: 255 }
    const records = [punch, punch, { ...punch, timestamp: '2026-12-14T12:00:00.000Z' }]
    expect(Database.saveUnclassifiedPunches(device, records)).toBe(3)
    expect(Database.saveUnclassifiedPunches(device, records)).toBe(0)
    const local = Database.listAttendance(-1, site)
    expect(local).toHaveLength(3)
    expect(local[0]).toMatchObject({ ...records[2], status: 'UNCLASSIFIED', synced: null })
    expect(new Set(local.map((row) => row.id)).size).toBe(3)
    expect(Database.listAttendanceByDevice(device)).toEqual(local)
    expect(Database.listAttendance(10, 'https://other.example')).toEqual([])
    expect(Database.getStats(site)).toMatchObject({ total: 3, unsynced: 0 })

    const ids = local.map((row) => row.id)
    Database.resetSyncStatus(ids)
    Database.resetSyncStatusByDate('2026-12-14', '2026-12-14')
    expect(Database.getUnsynced(50, site)).toEqual([])
    expect(Database.getUnsyncedByIds(ids, site)).toEqual([])
    expect(Database.getLastLog('007')).toBeUndefined()
    expect(Database.deleteAttendance(ids, 'https://other.example')).toBe(0)
    expect(Database.deleteAttendance([ids[0]], site)).toBe(1)
    expect(Database.clearAllLogs(site)).toBe(2)
  })

  it('merges access events by time and cleans up both types without leaking local records to ERP', () => {
    const site = 'https://mixed.example'
    const device_id = Database.ensureDevice('Test', '192.0.2.1', 4370, null, null, 0, site)
    const shared = { employee_id: '042', timestamp: '2005-12-12T07:00:00.000Z' }
    Database.saveUnclassifiedPunches(device_id, [{ ...shared, punch_code: 255 }])
    Database.insertAttendance({ ...shared, device_id, timestamp: '2005-12-12T08:00:00.000Z', status: 'IN', synced: 0 })
    expect(Database.listAttendance(2, site).map((row) => row.status)).toEqual(['IN', 'UNCLASSIFIED'])
    expect(Database.listAttendance(1, site)).toHaveLength(1)
    expect(Database.getUnsynced(10, site).map((row) => row.status)).toEqual(['IN'])
    expect(Database.deleteOldLogs(30, site)).toBe(2)
    Database.saveUnclassifiedPunches(device_id, [{ ...shared, punch_code: 255 }])
    Database.deleteDevice(device_id)
    expect(Database.listAttendanceByDevice(device_id)).toEqual([])
  })
})
