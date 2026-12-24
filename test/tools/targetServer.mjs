import Hapi from '@hapi/hapi'
import genGate from '../../src/_genGate.mjs'
import { LIMITS, genH2 } from './gateKit.mjs'


//受測伺服器(子行程), 供「請求目標不含路徑」之測試: 引數為JSON { mode, isH2 }
//每筆紀錄以{ log }、每個請求結束時各關卡之resultOf以{ results }、啟動後之埠以{ port }送回; 父行程結束時自行結束


let { mode, isH2 } = JSON.parse(process.argv[2])
let server = Hapi.server({ port: 0, host: '127.0.0.1', ...(isH2 ? genH2() : {}) })
let gates = []


let add = (tag, path, optAttach) => {
    let funLog = (label, { kind, reason, status, route }) => {
        if (kind !== undefined) { //掛入時之警告沒有種類
            process.send({ log: [tag, kind, reason, status, route] })
        }
    }
    let gate = genGate({ usePublic: true, tag, funLog }, LIMITS)
    gate.attach(server, optAttach)
    gate.route({ method: '*', path, gate: 'public', handler: () => 'reached' })
    gates.push(gate)
}


//modes, 各種掛載方式; 皆有可正常取用之/ok
let modes = {
    'self': () => add('a', '/ok'),
    'external': () => add('a', '/ok', { external: true }),
    'external after start': async () => {
        await server.start()
        add('a', '/ok', { external: true })
    },
    'two external': () => {
        add('a', '/a', { external: true })
        add('b', '/ok', { external: true })
    },
    'self and external': () => {
        add('a', '/ok', { selfGuarded: [{ method: '*', path: '/b' }] })
        add('b', '/b', { external: true })
    },
}


process.on('disconnect', () => process.exit())
server.events.on('response', (req) => process.send({ results: gates.map((v) => v.resultOf(req)) }))
await modes[mode]()
await server.start()
process.send({ port: server.info.port })
