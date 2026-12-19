import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import type { Device } from '../db/sqlite'

export function localDeviceSettings(wifiIp?: string, serialNumber?: string) {
  const wifi_ip = wifiIp?.trim() || null
  const serial_number = serialNumber?.trim() || null
  if (wifi_ip && (!isIPv4(wifi_ip) || wifi_ip === '0.0.0.0')) {
    throw new Error('Enter the IPv4 address shown in the terminal’s Wi-Fi settings.')
  }
  if (serial_number && !/^[A-Za-z0-9_.-]{1,64}$/.test(serial_number)) {
    throw new Error('Enter the serial number from the terminal label.')
  }
  return { wifi_ip, serial_number }
}

// Only the hardware connection uses the Wi-Fi IP. The database and ERP keep
// the original IP and port even when DHCP assigns a different address.
export function deviceConnection(device: Device) {
  return {
    ip: device.wifi_ip || device.ip,
    port: device.port,
    serial: device.serial_number || undefined,
    commKey: device.comm_key ?? '0',
    useUdp: device.use_udp === 1,
  }
}

export type ReaderRow = {
  user_id: string
  timestamp: string
  punch: number
  verify_mode: number
  device_uid: number
}

export async function readVerifiedDevice(
  ip: string,
  port: number,
  serial: string,
  commKey: string,
  download: boolean,
): Promise<ReaderRow[]> {
  if (!isIPv4(ip) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('The serial-verified reader requires an IPv4 address and a valid port.')
  }
  const { app } = require('electron') as typeof import('electron')
  const project = app?.getAppPath() ?? process.cwd()
  const adapter = app?.isPackaged
    ? path.join(process.resourcesPath, 'zk-read.py')
    : path.join(project, 'scripts', 'zk-read.py')
  const reader = path.join(
    app?.isPackaged ? app.getPath('userData') : path.join(project, '.cache'),
    'zkteco-native-reader',
  )
  const bundled = app?.isPackaged && process.platform === 'win32'
  const executable = bundled ? path.join(process.resourcesPath, 'zk-read.exe') : process.platform === 'win32' ? 'python' : 'python3'
  const args = bundled ? [reader] : ['-I', '-B', adapter, reader]
  let install = false
  if (bundled && ['reader_client.py', 'reader_crypto.py'].some(name => !existsSync(path.join(reader, name)))) {
    const { dialog } = require('electron') as typeof import('electron')
    const choice = await dialog.showMessageBox({
      type: 'question',
      message: 'Install the optional ZKTeco reader on this PC?',
      detail: 'Download two files from mohnori/zkteco-native-reader on GitHub. The app verifies both files before using them. No device credentials or attendance records are sent to GitHub.',
      buttons: ['Install reader', 'Cancel'],
      cancelId: 1,
    })
    if (choice.response !== 0) throw new Error('Reader setup cancelled. Select Connect to try again.')
    install = true
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      { timeout: install ? 110000 : 70000, windowsHide: true, maxBuffer: 12 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error(error.killed
            ? 'Reader timed out. Check the terminal IP and network from this PC.'
            : bundled
              ? `Windows reader failed to start or stopped (code ${error.code}). Check antivirus history and reinstall the latest update.`
              : `Python reader failed (code ${error.code}). Check Python 3 and the reader installation.`))
          return
        }
        try {
          const result = JSON.parse(stdout)
          if (result.error) {
            const hint = /authentication rejected/i.test(result.error)
              ? ' Check the Communication Key under PC Connection.'
              : ''
            reject(new Error(`ZKTeco ${ip}:${port} — ${result.error}${hint}`))
          } else if (Array.isArray(result.rows)) {
            resolve(result.rows)
          } else {
            reject(new Error('Missing attendance records in the ZKTeco response.'))
          }
        } catch {
          reject(new Error('Invalid response from the ZKTeco reader.'))
        }
      },
    )
    // Keep the Comm Key out of process listings, logs and command history.
    child.stdin?.on('error', reject)
    child.stdin?.end(JSON.stringify({ ip, port, serial, commKey, download, install }))
  })
}
