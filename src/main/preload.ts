import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  getStats: () => ipcRenderer.invoke('db:get-stats'),
  testDevice: (ip: string, port: number) =>
    ipcRenderer.invoke('device:test', { ip, port }),
  addDevice: (
    name: string,
    ip: string,
    port: number,
    opts?: {
      location?: string
      commKey?: string
      serialNumber?: string
      useUdp?: boolean
      latitude?: number
      longitude?: number
    },
  ) => ipcRenderer.invoke('device:add', { name, ip, port, ...(opts || {}) }),
  listDevices: () => ipcRenderer.invoke('device:list'),
  updateDeviceLocation: (
    id: number,
    location: string,
    latitude: number,
    longitude: number,
    commKey?: string,
    useUdp?: boolean,
    wifiIp?: string,
    serialNumber?: string,
  ) =>
    ipcRenderer.invoke('device:update-location', {
      id,
      location,
      latitude,
      longitude,
      commKey,
      useUdp,
      wifiIp,
      serialNumber,
    }),
  removeDevice: (id: number) => ipcRenderer.invoke('device:remove', id),
  fetchLogs: (
    ip: string,
    port?: number,
    name?: string,
    commKey?: string,
    useUdp?: boolean,
    options?: {
      doublePunchThreshold?: number
      startDate?: string
      endDate?: string
    },
  ) =>
    ipcRenderer.invoke('device:fetchLogs', {
      ip,
      port,
      name,
      commKey,
      useUdp,
      ...options,
    }),
  listAttendance: (limit?: number) =>
    ipcRenderer.invoke('attendance:list', { limit }),
  listAttendanceByDevice: (deviceId: number, limit?: number) =>
    ipcRenderer.invoke('attendance:listByDevice', { deviceId, limit }),
  listUnsyncedAttendance: () => ipcRenderer.invoke('attendance:unsynced'),
  markAttendanceSynced: (ids: number[]) =>
    ipcRenderer.invoke('attendance:markSynced', ids),
  resetSyncStatus: (ids: number[]) =>
    ipcRenderer.invoke('attendance:resetSyncStatus', ids),
  resetSyncStatusByDate: (startDate: string, endDate: string) =>
    ipcRenderer.invoke('attendance:resetSyncStatusByDate', {
      startDate,
      endDate,
    }),
  runSync: (ids?: number[]) => ipcRenderer.invoke('sync:run', ids),
  setCredentials: (baseUrl: string, auth: any) =>
    ipcRenderer.invoke('credentials:set', { baseUrl, auth }),
  getCredentials: () => ipcRenderer.invoke('credentials:get'),
  login: (url: string, username: string, password: string) =>
    ipcRenderer.invoke('auth:login', { url, username, password }),
  loginWithToken: (url: string, apiKey: string, apiSecret: string) =>
    ipcRenderer.invoke('auth:login-token', { url, apiKey, apiSecret }),
  logout: () => ipcRenderer.invoke('auth:logout'),
  getNetworkStatus: () => ipcRenderer.invoke('network:status'),
  log: (level: string, ...args: any[]) =>
    ipcRenderer.send('log', level, ...args),
  cleanupData: (days: number) => ipcRenderer.invoke('data:cleanup', days),
  clearAllLogs: () => ipcRenderer.invoke('data:clear-all'),
  deleteAttendance: (ids: number[]) =>
    ipcRenderer.invoke('attendance:delete', ids),
  // Frappe Sync (Phase 12 - sole sync destination)
  getFrappeSyncConfig: () => ipcRenderer.invoke('frappe:get-config'),
  syncToFrappe: () => ipcRenderer.invoke('frappe:sync'),
  setSyncInterval: (seconds: number) =>
    ipcRenderer.invoke('sync:set-interval', seconds),
  // Auto-Launch (Start on Windows Boot)
  getAutoLaunch: () => ipcRenderer.invoke('settings:get-auto-launch'),
  setAutoLaunch: (enabled: boolean) =>
    ipcRenderer.invoke('settings:set-auto-launch', enabled),
})
