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
async function discover(broadcast, duration = 5000, signal) {
  if (net.isIP(broadcast) !== 4) throw new Error('Specify an IPv4 broadcast address')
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
        const stereo = parseDiscovery(data, info.address)
        if (stereo) found.set(stereo.host, stereo)
      })
      tx.send(Buffer.from('fusion.client.probe'), 9631, broadcast, e => {if(e) error(e)})
    })
    return [...found.values()]
  } finally {
    for (const s of [rx,tx]) try { s.close() } catch {}
  }
}
if (require.main === module) discover(process.argv[2] || '255.255.255.255')
  .then(results => console.log(JSON.stringify(results, null, 2)))
  .catch(e => {console.error(e.message); process.exitCode = 1})
module.exports = {discover, parseDiscovery}
