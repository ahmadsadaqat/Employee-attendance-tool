import { describe, expect, it, vi } from 'vitest'
import { deviceConnection, localDeviceSettings, readVerifiedDevice } from './zk-reader'
import { commKeyText, selectPunches, ZKClient } from './zkclient'

vi.mock('./zk-reader', async (load) => ({
  ...await load<typeof import('./zk-reader')>(),
  readVerifiedDevice: vi.fn(),
}))

describe('ZKTeco Wi-Fi reader', () => {
  const device = {
    name: 'Test reader',
    ip: '192.0.2.10',
    port: 4370,
    comm_key: '001234',
    ...localDeviceSettings(' 192.0.2.11 ', ' TEST-01 '),
  }

  it('uses the exact key and serial for both connection checks and downloads', async () => {
    const read = vi.mocked(readVerifiedDevice)
    read.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { user_id: '123', timestamp: '2026-12-01T10:00:00', punch: 255, device_uid: 1, verify_mode: 1 },
    ])
    const opts = deviceConnection(device)
    expect(await ZKClient.testConnection(opts)).toEqual({ ok: true })
    expect(await ZKClient.fetchLogs(opts)).toEqual({ fetched: 1, skipped: 1, logs: [] })
    expect(read).toHaveBeenCalledWith('192.0.2.11', 4370, 'TEST-01', '001234', false)
    expect(read).toHaveBeenCalledWith('192.0.2.11', 4370, 'TEST-01', '001234', true)
    expect(commKeyText(' 000023 ')).toBe('000023')
  })

  it('never tries the legacy reader after a serial mismatch', async () => {
    vi.mocked(readVerifiedDevice).mockRejectedValueOnce(new Error('Reader serial mismatch'))
    await expect(ZKClient.fetchLogs(deviceConnection(device))).rejects.toThrow('serial mismatch')
  })

  it('can clear the override and rejects invalid Wi-Fi settings', () => {
    expect(deviceConnection({ ...device, ...localDeviceSettings('', '') }).ip).toBe(device.ip)
    expect(() => localDeviceSettings('0.0.0.0')).toThrow('IPv4')
    expect(() => localDeviceSettings('192.168.1.X')).toThrow('IPv4')
    expect(() => localDeviceSettings('', 'bad/serial')).toThrow('serial')
  })

  it('keeps dated IN and OUT punches and skips records without direction', () => {
    const punches = [0, 255, 1, 255].map((inOutStatus, index) => ({
      deviceUserId: '0012',
      recordTime: `2026-12-0${index + 1}T00:01:02`,
      inOutStatus,
    }))
    const result = selectPunches(punches, '2026-12-01', '2026-12-03')
    expect(result.fetched).toBe(4)
    expect(result.skipped).toBe(1)
    expect(result.logs.map((log) => log.status)).toEqual(['IN', 'OUT'])
    expect(result.logs[0].employee_id).toBe('0012')
  })

  it('recognizes 6001 without attempting a legacy authentication', async () => {
    const TCP = require('../../node-zklib/zklibtcp')
    const client = new TCP('192.0.2.10')
    const response = Buffer.alloc(8)
    response.writeUInt16LE(6001)
    client.executeCmd = vi.fn().mockResolvedValue(response)
    await expect(client.connect()).rejects.toMatchObject({ code: 'ZK_6001' })
    expect(client.executeCmd).toHaveBeenCalledTimes(1)
  })
})
