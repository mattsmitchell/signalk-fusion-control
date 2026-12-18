'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const net = require('node:net')
const {frame, Parser, decode} = require('../lib/protocol')
const {FusionClient} = require('../lib/client')
const {parseDiscovery} = require('../lib/discovery')
const makePlugin = require('../index')

function report(cmd, data) {
  const body = Buffer.from([cmd,128,...data])
  return Buffer.from([255,body.length,0,...body,body.reduce((a,b)=>a^b,0)])
}

class MockSocket extends EventEmitter {
  constructor() { super(); this.writes = []; this.levels = [4,4,9,11]; this.confirm = true }
  setKeepAlive() {}
  write(data) {
    this.writes.push(data)
    if (data[3] === 1) this.emit('data', Buffer.concat([
      report(0x1c,[24,24,24,24]),report(0x1d,this.levels)
    ]))
    if (data[3] === 0x18 && this.confirm) {
      this.levels[data[5]] = data[6]
      this.emit('data', report(0x1d,this.levels))
    }
    if (data[3] === 0x19 && this.confirm) {
      this.levels = [...data.subarray(5,-1)]
      this.emit('data', report(0x1d,this.levels))
    }
  }
  destroy() { this.emit('close') }
}
function clientFixture(timeoutMs=30) {
  const socket = new MockSocket()
  const client = new FusionClient({host:'127.0.0.1',timeoutMs,connect:()=>socket})
  client.start()
  socket.emit('connect')
  return {client,socket}
}

test('captured command bytes match exactly', () => {
  assert.equal(frame(1).toString('hex'),'ff0200010001')
  assert.equal(frame(0x18,[0,3]).toString('hex'),'ff0400180000031b')
  assert.equal(frame(0x19,[4,4,9,11]).toString('hex'),'ff060019000404090b1b')
})
test('fragmented and coalesced reports, checksum rejection', () => {
  const p = new Parser()
  const a = report(0x1c,[24,24,24,24])
  const b = report(0x1d,[4,4,9,11])
  assert.deepEqual(p.feed(a.subarray(0,6)),[])
  const frames = p.feed(Buffer.concat([a.subarray(6),b]))
  assert.deepEqual(frames.map(decode),[{type:'limits',values:[24,24,24,24]},{type:'levels',values:[4,4,9,11]}])
  b[b.length-1] ^= 1
  assert.deepEqual(p.feed(b),[])
})
test('status-only names decoded, malformed name rejected', () => {
  const p = new Parser()
  assert.deepEqual(decode(p.feed(report(0x21,[4,...Buffer.from('Helm'),0]))[0]),{type:'name',value:'Helm'})
  assert.deepEqual(decode(p.feed(report(0x2d,[0,5,...Buffer.from('Salon'),0]))[0]),{type:'zoneName',zone:0,value:'Salon'})
  assert.equal(decode(p.feed(report(0x21,[2,...Buffer.from('Helm'),0]))[0]),null)
})
test('single and group native writes confirmed, no write if already correct', async () => {
  const {client,socket}=clientFixture()
  try {
    assert.deepEqual(client.snapshot().levels,[4,4,9,11])
    assert.deepEqual(await client.setZone(0,3),[3,4,9,11])
    assert.deepEqual(await client.setAll([4,4,9,11]),[4,4,9,11])
    await client.setAll([4,4,9,11])
    assert.equal(socket.writes.length,3)
    await assert.rejects(client.setZone(0,25))
    await assert.rejects(client.setAll([4,4,9,25]))
    assert.equal(socket.writes.length,3)
  } finally {client.stop()}
})
test('timeout and concurrent command guard', async () => {
  const {client,socket}=clientFixture()
  try {
    socket.confirm=false
    const pending=client.setZone(0,3)
    await assert.rejects(client.setZone(1,3),/pending/)
    await assert.rejects(pending,/confirm/)
  } finally {client.stop()}
})
test('disconnect invalidates snapshot and stops further writes', async () => {
  const {client,socket}=clientFixture()
  try {
    socket.destroy()
    assert.equal(client.snapshot().online,false)
    assert.equal(client.snapshot().levels,null)
    await assert.rejects(client.setZone(0,3))
  } finally {client.stop()}
})
test('discovery requires matching sender and supported service', () => {
  const xml='<server name="Helm" esn="123" model="MS-RA770"><service name="fusion.audio.server" ip_address="10.1.2.3" port="7931"/></server>'
  assert.deepEqual(parseDiscovery(Buffer.from(xml),'10.1.2.3'),{name:'Helm',esn:'123',model:'MS-RA770',host:'10.1.2.3',port:7931})
  assert.equal(parseDiscovery(Buffer.from(xml),'10.1.2.4'),null)
})
test('plugin publishes zone paths and refuses disabled writes', async t => {
  const socket=new MockSocket()
  t.mock.method(net,'createConnection',()=>socket)
  const handlers=new Map(), values=new Map()
  const plugin=makePlugin({
    registerActionHandler:(_context,path,handler)=>handlers.set(path,handler),
    handleMessage:(_id,msg)=>msg.updates[0].values.forEach(v=>values.set(v.path,v.value))
  })
  try {
    plugin.start({host:'127.0.0.1'})
    socket.emit('connect')
    const base='entertainment.fusion.helm'
    assert.equal(values.get(base+'.online'),true)
    assert.equal(values.get(base+'.zones.tower.volume'),11/24)
    assert.equal(handlers.get(base+'.zones.salon.volume')('vessels.self','',0.25,()=>{}).statusCode,403)
    assert.equal(handlers.get(base+'.source.id')('vessels.self','',4,()=>{}).statusCode,403)
    assert.equal(socket.writes.length,1)
  } finally {plugin.stop()}
})
test('authorized action confirms the actual stereo response', async t => {
  const socket=new MockSocket()
  t.mock.method(net,'createConnection',()=>socket)
  const handlers=new Map()
  const plugin=makePlugin({registerActionHandler:(_context,path,handler)=>handlers.set(path,handler),handleMessage:()=>{}})
  try {
    plugin.start({host:'127.0.0.1',allowWrites:true})
    socket.emit('connect')
    const handler=handlers.get('entertainment.fusion.helm.zoneVolumes')
    let response
    const completion=new Promise(resolve => {response=handler('vessels.self','',[3,3,8,10],resolve)})
    assert.equal(response.statusCode,202)
    assert.equal((await completion).statusCode,200)
    assert.deepEqual(socket.levels,[3,3,8,10])
  } finally {plugin.stop()}
})

const discovery = require('../lib/discovery')
const radio = {host:'10.1.2.3',esn:'123'}
for (const [label, radios, options, expected] of [
  ['single radio', [radio], {}, radio.host],
  ['no radio', [], {}, null],
  ['ambiguous radios', [radio,{host:'10.1.2.4',esn:'456'}], {}, null],
  ['selected ESN', [radio,{host:'10.1.2.4',esn:'456'}], {esn:'456'}, '10.1.2.4'],
  ['missing ESN', [radio], {esn:'456'}, null],
  ['manual override', [], {host:'10.1.2.5'}, '10.1.2.5']
]) test('discovery: '+label, async t => {
  const probe=t.mock.method(discovery,'discover',async ()=>radios)
  const connect=t.mock.method(net,'createConnection',()=>new MockSocket())
  const plugin=makePlugin({handleMessage:()=>{}})
  try {
    plugin.start(options)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(probe.mock.callCount(),options.host ? 0 : 1)
    assert.equal(connect.mock.calls[0]?.arguments[0].host ?? null,expected)
  } finally {plugin.stop()}
})
test('late discovery cannot connect after stop',async t=>{
  t.mock.method(discovery,'discover',async ()=>[radio])
  const connect=t.mock.method(net,'createConnection',()=>new MockSocket())
  const plugin=makePlugin({handleMessage:()=>{}})
  plugin.start()
  plugin.stop()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(connect.mock.callCount(),0)
})

test('directed broadcasts only for eligible local private networks', () => {
  const nic = (address, netmask='255.255.255.0', internal=false) => ({address,netmask,internal})
  const list = discovery.networks({a:[nic('10.10.10.124'),nic('10.10.10.125'),
    nic('172.16.1.1','255.255.240.0'),nic('172.31.10.1'),nic('192.168.4.130','255.255.255.128')],
    b:[nic('172.15.1.1'),nic('172.32.0.1'),nic('192.169.0.1'),nic('100.64.1.1'),
      nic('10.1.1.1','255.255.255.254'),nic('10.2.1.1','255.255.255.255'),
      nic('10.4.4.1','255.0.255.0'),nic('10.6.1.1','255.255.255.0',true),
      nic('192.168.4.2','255.0.0.0'),nic('::1')]})
  assert.deepEqual(list.map(t=>t.broadcast),['10.10.10.255','172.16.15.255','172.31.10.255','192.168.4.255'])
})
test('captured title, UTF8 artist, album, title transition and disconnect',()=>{
  const {socket,client}=clientFixture()
  const meta=(cmd,s)=>report(cmd,[11,0,0,0,0,Buffer.byteLength(s),...Buffer.from(s),0])
  try {
    socket.emit('data',Buffer.from('ff120005800b0000000009312c2032204d616e790093','hex'))
    socket.emit('data',Buffer.concat([meta(6,'Björk'),meta(7,'Album')]))
    assert.deepEqual(client.snapshot().track,{title:'1, 2 Many',artist:'Björk',album:'Album'})
    socket.emit('data',meta(5,'Next'))
    assert.deepEqual(client.snapshot().track,{title:'Next'})
    socket.destroy()
    assert.deepEqual(client.snapshot().track,{})
  } finally {client.stop()}
})

const sourceReport = (id, active, type, flags, name) =>
  report(0x02, [id, active, type, flags, Buffer.byteLength(name), ...Buffer.from(name), 0])
const aliasReport = (id, name) => report(0x56, [id, Buffer.byteLength(name), ...Buffer.from(name), 0])
const sourceList = () => Buffer.concat([
  Buffer.from('ff0800568003035353420094','hex'),
  Buffer.from('ff0c000280030b02c504417578310034','hex'),
  Buffer.from('ff0c000280040b02c504417578320030','hex'),
  Buffer.from('ff0f0002800b0b110507416972506c617900ef','hex'),
  Buffer.from('ff0c0002800c0b12850455506e50002d','hex'),
  Buffer.from('ff0c00568004075369676e616c4b00a0','hex')
])

test('captured source reports distinguish described from active and support aliases', () => {
  const p = new Parser()
  const values = p.feed(sourceList()).map(decode)
  assert.deepEqual(values[1], {type:'sourceInfo', id:3, activeId:11, sourceType:2, flags:197,nativeName:'Aux1'})
  assert.deepEqual(values[0], {type:'sourceAlias', id:3, name:'SSB'})
  assert.equal(decode(p.feed(report(0x02,[3,11,2,197,8,65,0]))[0]),null)
  assert.equal(decode(p.feed(report(0x56,[3,2,65,0]))[0]),null)
  const {client,socket} = clientFixture()
  try {
    socket.emit('data', sourceList())
    assert.equal(client.snapshot().sourceId,11)
    assert.equal(client.snapshot().source.name,'AirPlay')
    assert.equal(client.snapshot().sources.find(s=>s.id===3).name,'SSB')
    assert.equal(client.snapshot().sources.find(s=>s.id===4).name,'SignalK')
    socket.emit('data',aliasReport(3,'Radio'))
    assert.equal(client.snapshot().sources.find(s=>s.id===3).name,'Radio')
    socket.emit('data',sourceReport(3,3,2,197,'Aux1'))
    assert.equal(client.snapshot().source.name,'Radio')
    socket.destroy()
    assert.equal(client.snapshot().sourceId,null)
    assert.deepEqual(client.snapshot().sources,[])
  } finally {client.stop()}
})

test('source confirmation requires active ID, not described ID or track metadata', async () => {
  const {client,socket} = clientFixture(100)
  try {
    socket.emit('data',sourceList())
    let confirmed = false
    const pending = client.setSource(4).then(v=>{confirmed=true;return v})
    assert.equal(socket.writes.at(-1).toString('hex'),'ff030002000406')
    socket.emit('data',sourceReport(4,11,2,197,'Aux2'))
    socket.emit('data',report(0x04,[4, ...Array(18).fill(0)]))
    socket.emit('data',report(0x1d,[4,4,9,11]))
    await Promise.resolve()
    assert.equal(confirmed,false)
    await assert.rejects(client.setZone(0,3),/pending/)
    socket.emit('data',sourceReport(11,4,17,4,'AirPlay'))
    assert.equal(await pending,4)
    assert.equal(client.snapshot().source.name,'SignalK')
    await client.setSource(4)
    assert.equal(socket.writes.length,2)
    await assert.rejects(client.setSource(200),/advertised/)
    await assert.rejects(client.setSource('4'),/advertised/)
  } finally {client.stop()}
})

test('source timeout and disconnect never claim confirmation',async()=>{
  const {client,socket}=clientFixture(20)
  try {
    socket.emit('data',sourceList())
    await assert.rejects(client.setSource(3),/confirm the requested source/)
    const pending=client.setSource(4)
    socket.destroy()
    await assert.rejects(pending,/disconnected/)
  } finally {client.stop()}
})

test('source change clears old metadata, including unsolicited changes',()=>{
  const {client,socket}=clientFixture()
  const meta=(id,title)=>report(5,[id,0,0,0,0,Buffer.byteLength(title),...Buffer.from(title),0])
  try {
    socket.emit('data',sourceList())
    socket.emit('data',meta(11,'Old track'))
    assert.equal(client.snapshot().track.title,'Old track')
    socket.emit('data',sourceReport(3,3,2,197,'Aux1'))
    assert.deepEqual(client.snapshot().track,{})
    socket.emit('data',meta(11,'Late AirPlay metadata'))
    assert.deepEqual(client.snapshot().track,{})
    socket.emit('data',meta(12,'New UPnP track'))
    socket.emit('data',sourceReport(12,12,18,133,'UPnP'))
    assert.equal(client.snapshot().track.title,'New UPnP track')
  } finally {client.stop()}
})

test('source PUT permissions independent of volume; confirmed by native active ID',async t=>{
  const socket=new MockSocket()
  t.mock.method(net,'createConnection',()=>socket)
  const handlers=new Map(), values=new Map()
  const plugin=makePlugin({registerActionHandler:(_c,p,h)=>handlers.set(p,h),
    handleMessage:(_id,msg)=>msg.updates[0].values.forEach(v=>values.set(v.path,v.value))})
  try {
    const base='entertainment.fusion.helm'
    plugin.start({host:'127.0.0.1',allowSourceWrites:true})
    socket.emit('connect')
    const handler = handlers.get(base+'.source.id')
    assert.equal(handler('','',4,()=>{}).statusCode,503)
    socket.emit('data',sourceList())
    assert.equal(values.get(base+'.source.id'),11)
    assert.equal(values.get(base+'.source.name'),'AirPlay')
    assert.equal(values.get(base+'.source.nativeName'),'AirPlay')
    assert.equal(values.get(base+'.sources').find(s=>s.id===4).name,'SignalK')
    assert.equal(handler('','',200,()=>{}).statusCode,400)
    assert.equal(handlers.get(base+'.zoneVolumes')('','',[1,1,1,1],()=>{}).statusCode,403)
    let response
    const complete = new Promise(resolve=> response=handler('','',4,resolve))
    assert.equal(response.statusCode,202)
    socket.emit('data',sourceReport(4,4,2,197,'Aux2'))
    assert.equal((await complete).statusCode,200)
    assert.equal(values.get(base+'.source.id'),4)
    assert.equal(values.get(base+'.source.name'),'SignalK')
    assert.equal(values.get(base+'.source.nativeName'),'Aux2')
    plugin.stop()
    assert.equal(values.get(base+'.source.id'),null)
  } finally {plugin.stop()}
})

test('native heartbeat refreshes source ID only and is throttled', t=>{
  const socket=new MockSocket()
  t.mock.method(net,'createConnection',()=>socket)
  let now=100000
  t.mock.method(Date,'now',()=>now)
  const updates=[]
  const plugin=makePlugin({handleMessage:(_id,msg)=>updates.push(msg.updates[0].values)})
  try {
    plugin.start({host:'127.0.0.1'})
    socket.emit('connect')
    socket.emit('data',sourceList())
    const count=updates.length
    now+=9999
    socket.emit('data',report(0x20,[1]))
    assert.equal(updates.length,count)
    now++
    socket.emit('data',report(0x20,[1]))
    assert.deepEqual(updates.at(-1),[{path:'entertainment.fusion.helm.source.id',value:11}])
    socket.emit('data',report(0x20,[1]))
    assert.equal(updates.length,count+1)
  } finally {plugin.stop()}
})
