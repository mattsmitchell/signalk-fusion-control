'use strict'
const {FusionClient} = require('./lib/client')
const {MAX_LEVEL, validVector} = require('./lib/protocol')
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
  const publish = (values) => app.handleMessage(id, {
    context: 'vessels.self', updates: [{source: {label: id}, timestamp: new Date().toISOString(), values}]
  })
  plugin.schema = {
    type: 'object',
    properties: {
      host: {type: 'string', title: 'Fusion IPv4 address', default: ''},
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
  plugin.start = (options = {}) => {
    config = {host: '', instance: 'helm', zoneIds: zones, allowWrites: false, ...options}
    const slug = v => typeof v === 'string' && /^[a-z][a-z0-9_-]*$/.test(v)
    if (net.isIP(config.host) !== 4 || !slug(config.instance) ||
        !Array.isArray(config.zoneIds) || config.zoneIds.length !== 4 ||
        new Set(config.zoneIds).size !== 4 || !config.zoneIds.every(slug))
      throw new Error('Invalid IPv4 address, instance or zone IDs')
    base = 'entertainment.fusion.' + config.instance
    paths = config.zoneIds.map(z => base + '.zones.' + z)
    client = new FusionClient({host: config.host})
    client.on('status', report)
    client.on('diagnostic', msg => app.debug?.('Fusion: ' + msg))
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
    report(client.snapshot())
    client.start()
  }
  plugin.stop = () => {
    active = false
    generation++
    if (client) client.stop()
    client = null
  }
  return plugin
}
