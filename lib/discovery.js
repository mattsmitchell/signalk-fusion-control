'use strict'
const dgram = require('node:dgram')
const net = require('node:net')

function attributes(raw) {
  const result = {}
  for (const match of raw.matchAll(/([a-z_]+)="([^"]*)"/gi)) {
    const key = match[1].toLowerCase()
    if (['name','esn','model','mac_address','hostname','ip_address','port','version','sw_ver'].includes(key))
      result[key] = match[2].replace(/&(amp|quot|lt|gt|apos);/g, (_, entity) =>
        ({amp:'&',quot:'"',lt:'<',gt:'>',apos:"'"})[entity])
  }
  return result
}
function parseDiscovery(data, sender) {
  const xml = data.toString('utf8')
  const server = xml.match(/<server\s+([^>]+)>/)
  if (!server) return null
  for (const service of xml.matchAll(/<service\s+([^>]+)\/?\s*>/g)) {
    const a = attributes(service[1])
    if (a.name === 'fusion.audio.server' && a.ip_address === sender && Number(a.port) === 7931)
      return {...attributes(server[1]), host: sender, port: 7931}
  }
  return null
}
const os = require('node:os')
const numeric = ip => ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
const dotted = n => [24,16,8,0].map(k => (n >>> k) & 255).join('.')
const privateBlocks = [['10.0.0.0',8], ['172.16.0.0',12], ['192.168.0.0',16]]

function networks(interfaces = os.networkInterfaces()) {
  const found = new Map()
  for (const item of Object.values(interfaces).flat()) {
    if (!item || item.internal || net.isIP(item.address) !== 4 || net.isIP(item.netmask) !== 4) continue
    const ip = numeric(item.address)
    const mask = numeric(item.netmask)
    const hosts = (~mask) >>> 0
    if (hosts < 3 || (hosts & (hosts + 1)) !== 0) continue
    const first = (ip & mask) >>> 0
    const last = first + hosts
    if (!privateBlocks.some(([start, bits]) =>
      first >= numeric(start) && last < numeric(start) + 2 ** (32 - bits))) continue
    found.set(dotted(last), {first, last, broadcast: dotted(last)})
  }
  return [...found.values()]
}

async function discover(duration = 5000, signal) {
  const targets = networks()
  if (!targets.length) throw new Error('No private IPv4 broadcast networks available')
  const rx = dgram.createSocket({type:'udp4', reuseAddr:true})
  const tx = dgram.createSocket('udp4')
  const found = new Map()
  const bind = (s, port) => new Promise((resolve,reject) => {
    s.once('error', reject)
    s.bind(port, () => {s.off('error', reject); resolve()})
  })
  try {
    await bind(rx, 9630)
    await bind(tx, 9631)
    tx.setBroadcast(true)
    await new Promise((resolve,reject) => {
      const timer = setTimeout(resolve, duration)
      if (signal?.aborted) { clearTimeout(timer); resolve(); return }
      signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, {once:true})
      const error = e => {clearTimeout(timer); reject(e)}
      rx.on('error', error)
      tx.on('error', error)
      rx.on('message', (data, info) => {
        const sender = numeric(info.address)
        if (!targets.some(t => sender > t.first && sender < t.last)) return
        const stereo = parseDiscovery(data, info.address)
        if (stereo) found.set(stereo.host, stereo)
      })
      let failed = 0
      for (const {broadcast} of targets) {
        tx.send(Buffer.from('fusion.client.probe'), 9631, broadcast, e => {
          if (e && ++failed === targets.length) error(e)
        })
      }
    })
    return [...found.values()]
  } finally {
    for (const s of [rx,tx]) try { s.close() } catch {}
  }
}
if (require.main === module) discover()
  .then(results => console.log(JSON.stringify(results, null, 2)))
  .catch(e => {console.error(e.message); process.exitCode = 1})
module.exports = {discover, parseDiscovery, networks}
