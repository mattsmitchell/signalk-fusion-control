'use strict'
const net = require('node:net')
const {EventEmitter} = require('node:events')
const {frame, Parser, decode, validLevel, validVector} = require('./protocol')

class FusionClient extends EventEmitter {
  constructor({host, port = 7931, reconnectMs = 5000, timeoutMs = 5000, connect = net.createConnection}) {
    super()
    Object.assign(this, {host, port, reconnectMs, timeoutMs, connect})
    this.active = false
    this.socket = null
    this.retry = null
    this.initial = null
    this.pending = null
    this.reset()
  }
  reset() {
    this.online = false
    this.levels = null
    this.limits = null
    this.track = {}
    this.source = null
    this.name = null
    this.zoneNames = [null, null, null, null]
  }
  snapshot() {
    return {track: {...this.track}, online: this.online, levels: this.levels?.slice() ?? null,
      limits: this.limits?.slice() ?? null, name: this.name, zoneNames: this.zoneNames.slice()}
  }
  publish() { this.emit('status', this.snapshot()) }
  start() {
    if (this.active) return
    this.active = true
    this.open()
  }
  stop() {
    this.active = false
    clearTimeout(this.retry)
    clearTimeout(this.initial)
    this.finish(new Error('Plugin stopped'))
    const sock = this.socket
    this.socket = null
    if (sock) sock.destroy()
    this.reset()
    this.publish()
  }
  open() {
    if (!this.active || this.socket) return
    const parser = new Parser()
    let sock
    try { sock = this.connect({host: this.host, port: this.port}) }
    catch (e) { this.emit('diagnostic', e.message); this.schedule(); return }
    this.socket = sock
    const current = () => this.socket === sock && this.active
    this.initial = setTimeout(() => {
      if (current() && !this.online) sock.destroy(new Error('Initial volume snapshot timed out'))
    }, this.timeoutMs)
    sock.setKeepAlive(true, 10000)
    sock.on('connect', () => {
      if (current()) sock.write(frame(0x01))
    })
    sock.on('data', chunk => {
      if (!current()) return
      for (const f of parser.feed(chunk)) {
        const value = decode(f)
        if (!value) continue
        if (value.type === 'source' || value.type === 'track') {
          if (value.source !== this.source) this.track = {}
          this.source = value.source
          if (value.type === 'track') {
            if (value.field === 'title' && value.value !== this.track.title) this.track = {}
            this.track[value.field] = value.value
          }
        }
        if (value.type === 'levels') this.levels = value.values
        if (value.type === 'limits') this.limits = value.values
        if (value.type === 'name') this.name = value.value
        if (value.type === 'zoneName') this.zoneNames[value.zone] = value.value
        this.online = Boolean(this.levels && this.limits &&
          this.levels.every((v, i) => v <= this.limits[i]))
        if (this.online) clearTimeout(this.initial)
        this.publish()
        if (this.online && value.type === 'levels' && this.pending && this.pending.matches(this.levels))
          this.finish(null, this.levels.slice())
      }
    })
    sock.on('error', err => {
      if (current()) this.emit('diagnostic', err.message)
    })
    sock.on('close', () => {
      if (!current()) return
      clearTimeout(this.initial)
      this.socket = null
      this.finish(new Error('Fusion disconnected'))
      this.reset()
      this.publish()
      this.emit('disconnected')
      this.schedule()
    })
  }
  schedule() {
    if (this.active) this.retry = setTimeout(() => this.open(), this.reconnectMs)
  }
  finish(err, result) {
    const p = this.pending
    if (!p) return
    this.pending = null
    clearTimeout(p.timer)
    if (err) p.reject(err)
    else p.resolve(result)
  }
  command(command, payload, matches) {
    if (!this.online || !this.socket) return Promise.reject(new Error('Fusion offline'))
    if (this.pending) return Promise.reject(new Error('Another volume command is pending'))
    if (matches(this.levels)) return Promise.resolve(this.levels.slice())
    return new Promise((resolve, reject) => {
      this.pending = {matches, resolve, reject, timer: setTimeout(() => {
        this.finish(new Error('Fusion did not confirm the requested volume'))
      }, this.timeoutMs)}
      try { this.socket.write(frame(command, payload)) }
      catch (e) { this.finish(e) }
    })
  }
  setZone(zone, level) {
    if (!Number.isInteger(zone) || zone < 0 || zone > 3 || !validLevel(level))
      return Promise.reject(new Error('Invalid zone or volume'))
    if (!this.online || level > this.limits[zone])
      return Promise.reject(new Error('Fusion offline or volume exceeds zone limit'))
    return this.command(0x18, [zone, level], levels => levels[zone] === level)
  }
  setAll(levels) {
    if (!validVector(levels) || !this.online || levels.some((v,i) => v > this.limits[i]))
      return Promise.reject(new Error('Invalid volumes, Fusion offline, or volume exceeds limit'))
    const target = levels.slice()
    return this.command(0x19, target, actual => actual.every((v,i) => v === target[i]))
  }
}

module.exports = {FusionClient}
