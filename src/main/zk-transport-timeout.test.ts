import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ZKLibTCP = require('../../node-zklib/zklibtcp')
const ZKLibUDP = require('../../node-zklib/zklibudp')

class FakeTcpSocket extends EventEmitter {
  write(_message: Buffer, _encoding: null, callback: (error?: Error) => void) {
    callback()
  }
}

class FakeUdpSocket extends EventEmitter {
  send(
    _message: Buffer,
    _offset: number,
    _length: number,
    _port: number,
    _ip: string,
    callback: (error?: Error) => void,
  ) {
    callback()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ZKTeco transport response timeouts', () => {
  it('uses the configured timeout for a TCP connection handshake', async () => {
    vi.useFakeTimers()
    const client = new ZKLibTCP('192.0.2.10', 4370, 3000)
    const socket = new FakeTcpSocket()
    client.socket = socket

    const request = client.writeMessage(Buffer.from([1]), true)
    let state = 'pending'
    void request.catch(() => {
      state = 'rejected'
    })

    await vi.advanceTimersByTimeAsync(2000)
    expect(state).toBe('pending')

    await vi.advanceTimersByTimeAsync(1000)
    await expect(request).rejects.toThrow('TIMEOUT_ON_WRITING_MESSAGE')
    expect(socket.listenerCount('data')).toBe(0)
  })

  it('uses the configured timeout for a UDP connection handshake', async () => {
    vi.useFakeTimers()
    const client = new ZKLibUDP('192.0.2.10', 4370, 3000, 5000)
    const socket = new FakeUdpSocket()
    client.socket = socket

    const request = client.writeMessage(Buffer.from([1]), true)
    let state = 'pending'
    void request.catch(() => {
      state = 'rejected'
    })

    await vi.advanceTimersByTimeAsync(2000)
    expect(state).toBe('pending')

    await vi.advanceTimersByTimeAsync(1000)
    await expect(request).rejects.toThrow('TIMEOUT_ON_WRITING_MESSAGE')
    expect(socket.listenerCount('message')).toBe(0)
  })
})
