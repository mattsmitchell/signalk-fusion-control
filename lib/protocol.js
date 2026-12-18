'use strict'
const MAX_LEVEL = 24
const validLevel = v => Number.isInteger(v) && v >= 0 && v <= MAX_LEVEL
const validVector = v => Array.isArray(v) && v.length === 4 && v.every(validLevel)
const checksum = b => b.reduce((acc, n) => acc ^ n, 0)

function frame(command, data = []) {
  const body = Buffer.from([command, 0, ...data])
  const head = Buffer.from([255, body.length & 255, body.length >> 8])
  return Buffer.concat([head, body, Buffer.from([checksum(body)])])
}

class Parser {
  constructor() { this.buffer = Buffer.alloc(0) }
  feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    const frames = []
    while (this.buffer.length >= 4) {
      if (this.buffer[0] !== 255) {
        this.buffer = this.buffer.subarray(1)
        continue
      }
      const len = this.buffer.readUInt16LE(1)
      if (len < 2 || len > 4096) {
        this.buffer = this.buffer.subarray(1)
        continue
      }
      if (this.buffer.length < len + 4) break
      const packet = this.buffer.subarray(0, len + 4)
      this.buffer = this.buffer.subarray(len + 4)
      if (checksum(packet.subarray(3)) === 0)
        frames.push({command: packet[3], flag: packet[4], data: packet.subarray(5, -1)})
    }
    return frames
  }
}

function decode({command, flag, data}) {
  if (flag !== 0x80) return null
  if (command >= 5 && command <= 7 && data.length >= 7 &&
      data[5] === data.length - 7 && data.at(-1) === 0) {
    return {type: 'track', field: ['title','artist','album'][command - 5],
      source: data[0], value: data.subarray(6, -1).toString('utf8') || null}
  }
  // Every 0x02 report contains both the described input and the active input.
  // Neither the described input nor a metadata packet is a source-change ACK.
  if (command === 0x02 && data.length >= 6 &&
      data[4] === data.length - 6 && data.at(-1) === 0)
    return {type: 'sourceInfo', id: data[0], activeId: data[1], sourceType: data[2],
      flags: data[3], nativeName: data.subarray(5, -1).toString('utf8')}
  if (command === 0x56 && data.length >= 3 &&
      data[1] === data.length - 3 && data.at(-1) === 0)
    return {type: 'sourceAlias', id: data[0], name: data.subarray(2, -1).toString('utf8')}
  if (command === 0x20 && data.length === 1 && data[0] === 1) return {type: 'heartbeat'}
  if (command === 4 && data.length === 19) return {type:'source', source:data[0]}
  if (command === 0x1c || command === 0x1d) {
    const values = [...data]
    if (!validVector(values)) return null
    return {type: command === 0x1c ? 'limits' : 'levels', values}
  }
  if (command === 0x21 && data.length >= 2 && data[0] === data.length - 2 && data.at(-1) === 0)
    return {type: 'name', value: data.subarray(1, -1).toString('utf8')}
  if (command === 0x2d && data.length >= 3 && data[0] < 4 && data[1] === data.length - 3 && data.at(-1) === 0)
    return {type: 'zoneName', zone: data[0], value: data.subarray(2, -1).toString('utf8')}
  return null
}

module.exports = {MAX_LEVEL, validLevel, validVector, frame, Parser, decode}
