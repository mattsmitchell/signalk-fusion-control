'use strict'
const {FusionClient} = require('./lib/client')
const {MAX_LEVEL, validVector} = require('./lib/protocol')
const discovery = require('./lib/discovery')
const net = require('node:net')

const id = 'signalk-fusion-control'
const done = (statusCode, message) => ({state: 'COMPLETED', statusCode, message})
const zones = ['salon', 'cockpit', 'bow', 'tower']

module.exports = function (app) {
  const plugin = {id, name: 'Fusion Control',
    description: 'Monitor and control Fusion native Ethernet zone volumes'}
  let client = null
  let active = false
  let generation = 0
  let config = {}
  let base = ''
  let paths = []
  let retry, serial, scan
  const publish = (values) => app.handleMessage(id, {
    context: 'vessels.self', updates: [{source: {label: id}, timestamp: new Date().toISOString(), values}]
  })
  plugin.schema = {
    type: 'object',
    properties: {
      host: {type: 'string', title: 'Fusion IPv4 override (blank for automatic discovery)', default: ''},
      broadcast: {type: 'string', title: 'Discovery broadcast IPv4 address', default: '255.255.255.255'},
      esn: {type: 'string', title: 'Optional radio ESN for automatic discovery', default: ''},
      instance: {type: 'string', title: 'Stable Signal K device ID (not the stereo display name)', default: 'helm', pattern: '^[a-z][a-z0-9_-]*$'},
      zoneIds: {type: 'array', title: 'Stable IDs for zones 1–4', minItems: 4, maxItems: 4, uniqueItems: true,
        items: {type: 'string', pattern: '^[a-z][a-z0-9_-]*$'}, default: zones},
      allowWrites: {type: 'boolean', title: 'Enable volume control via authorized Signal K PUTs', default: false}
    }
  }
  function report(s) {
    const values = [{path: base + '.online', value: s.online},
      {path: base + '.name', value: s.name}]
    for (let i = 0; i < 4; i++) {
      const root = paths[i]
      values.push({path: root + '.name', value: s.zoneNames[i]},
        {path: root + '.level', value: s.online ? s.levels[i] : null},
        {path: root + '.limit', value: s.online ? s.limits[i] : null},
        {path: root + '.volume', value: s.online ? s.levels[i] / MAX_LEVEL : null})
    }
    values.push({path: base + '.zoneVolumes', value: s.online ? s.levels : null})
    publish(values)
  }
  function register(path, validate, run) {
    const registeredGeneration = generation
    app.registerActionHandler('vessels.self', path, (_context, _path, value, callback) => {
      if (!active || registeredGeneration !== generation || !client?.online) return done(503, 'Fusion unavailable')
      if (config.allowWrites !== true) return done(403, 'Fusion volume writes disabled')
      if (!validate(value)) return done(400, 'Invalid volume value or above configured limit')
      if (client.pending) return done(409, 'Another volume command is pending')
      if (typeof callback !== 'function') return done(500, 'Signal K completion callback unavailable')
      run(value).then(() => callback(done(200, 'Confirmed by Fusion')),
        err => callback(done(502, err.message)))
      return {state: 'PENDING', statusCode: 202}
    })
  }
  function connect(host, gen) {
    const current = new FusionClient({host})
    client = current
    current.on('status', s => {
      if (client !== current) return
      report(s)
      if (s.online) app.setPluginStatus?.('Connected to ' + host)
    })
    current.on('diagnostic', msg => app.debug?.('Fusion: ' + msg))
    if (!config.host) current.once('disconnected', () => {
      if (!active || gen !== generation || client !== current) return
      current.stop()
      client = null
      schedule(gen, 'Radio disconnected')
    })
    app.setPluginStatus?.('Connecting to ' + host)
    publish([{path: base + '.address', value: host}])
    current.start()
  }
  function schedule(gen, message) {
    app.setPluginStatus?.(message + '. Searching again in 15 seconds')
    retry = setTimeout(() => search(gen), 15000)
  }
  async function search(gen) {
    if (!active || gen !== generation) return
    app.setPluginStatus?.('Searching for Fusion radios')
    publish([{path: base + '.address', value: null}])
    scan = new AbortController()
    let radios
    try {
      radios = await discovery.discover(config.broadcast, 5000, scan.signal)
    } catch (err) {
      if (active && gen === generation) schedule(gen, err.message)
      return
    }
    if (!active || gen !== generation) return
    const matches = serial ? radios.filter(r => r.esn === serial) : radios
    if (matches.length !== 1) {
      const choices = radios.map(r => [r.name, r.esn, r.host].join(' ')).join(', ')
      schedule(gen, (matches.length ? 'Multiple radios, specify ESN or IP' : 'No matching radio') +
        (choices ? ' (' + choices + ')' : ''))
      return
    }
    const radio = matches[0]
    serial ||= radio.esn
    connect(radio.host, gen)
  }
  plugin.start = (options = {}) => {
    if (active) plugin.stop()
    config = {host: '', instance: 'helm', zoneIds: zones, allowWrites: false, ...options}
    config.host = (config.host || '').trim()
    config.broadcast = (config.broadcast || '').trim() || '255.255.255.255'
    serial = (config.esn || '').trim()
    const slug = v => typeof v === 'string' && /^[a-z][a-z0-9_-]*$/.test(v)
    if ((config.host && net.isIP(config.host) !== 4) || net.isIP(config.broadcast) !== 4 || !slug(config.instance) ||
        !Array.isArray(config.zoneIds) || config.zoneIds.length !== 4 ||
        new Set(config.zoneIds).size !== 4 || !config.zoneIds.every(slug))
      throw new Error('Invalid IPv4 address, instance or zone IDs')
    base = 'entertainment.fusion.' + config.instance
    paths = config.zoneIds.map(z => base + '.zones.' + z)
    generation++
    active = true
    if (typeof app.registerActionHandler === 'function') {
      for (let i = 0; i < 4; i++) {
        register(paths[i] + '.volume',
          v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 &&
            Math.round(v * MAX_LEVEL) <= client.limits[i],
          v => client.setZone(i, Math.round(v * MAX_LEVEL)))
      }
      register(base + '.zoneVolumes',
        v => validVector(v) && v.every((n,i) => n <= client.limits[i]),
        v => client.setAll(v))
    } else app.error?.('Signal K action handlers unavailable; volume control disabled')
    report({online:false, name:null, zoneNames:[null,null,null,null]})
    if (config.host) connect(config.host, generation)
    else search(generation)
  }
  plugin.stop = () => {
    active = false
    clearTimeout(retry)
    scan?.abort()
    generation++
    if (client) client.stop()
    client = null
  }
  return plugin
}
