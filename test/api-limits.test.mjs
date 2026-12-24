import assert from 'assert/strict'
import Hapi from '@hapi/hapi'
import createServGate from '../src/createServGate.mjs'
import bodyLimits from '../src/_bodyLimits.mjs'
import { AUTH, BIN_TYPE, F404, F413, TOKEN, brief, call, until, useKit } from './tools/gateKit.mjs'


//規格第4節之本體時限正式值: 由公開入口建立關卡, 記錄其所設計時器之毫秒數(其他測試以短值注入)


describe('api-limits', function() {
    useKit()
    let server = null
    let raw = globalThis.setTimeout
    let seen = []

    beforeEach(async () => {
        server = Hapi.server({ port: 0, host: '127.0.0.1' })
        seen.length = 0
        globalThis.setTimeout = (fun, ms, ...args) => {
            seen.push(ms)
            return raw(fun, ms, ...args)
        }
    })
    afterEach(async () => {
        globalThis.setTimeout = raw
        await server.stop({ timeout: 50 })
    })

    //open, 由公開入口建立; extra為createServGate之其餘引數
    let open = async (payload, extra = []) => {
        let gate = createServGate({ token: TOKEN }, ...extra)
        gate.attach(server)
        gate.route({ method: 'POST', path: '/a', gate: 'login', options: { payload }, handler: () => 'x' })
        await server.start()
        seen.length = 0
        return server.info.port
    }

    it('the formal values', function() {
        assert.deepEqual(bodyLimits, { grace: 1000, special: 10000, discard: 60000 })
        assert.equal(Object.isFrozen(bodyLimits), true)
    })

    it('an unknown path: 10 seconds', async function() {
        let port = await open()
        assert.equal(brief(await call(port, 'POST', '/nope', { body: 'x' })), F404)
        assert.ok(seen.includes(10000), String(seen))
    })

    it('payload.timeout plus 1 second', async function() {
        let port = await open({ timeout: 7000 })
        assert.equal(brief(await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })), '200 x')
        assert.ok(seen.includes(8000), String(seen))
    })

    it('the default payload.timeout of hapi: 11 seconds', async function() {
        let port = await open()
        await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })
        assert.ok(seen.includes(11000), String(seen))
    })

    it('payload.timeout false and over maxBytes: 60 seconds', async function() {
        let port = await open({ timeout: false, maxBytes: 5 })
        assert.equal(brief(await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x'.repeat(6) })), F413)
        assert.ok(seen.includes(60000), String(seen))
    })

    it('payload.timeout false and a body that is refused by its headers: 60 seconds', async function() {
        let port = await open({ timeout: false, allow: 'application/json' })
        assert.equal((await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })).status, 415)
        assert.ok(seen.includes(60000), String(seen))
    })

    it('a payload.timeout close to the largest timer does not become 1 millisecond', async function() {
        for (let timeout of [2147483647, 2147482648, 2147482647]) {
            let one = Hapi.server({ port: 0, host: '127.0.0.1' })
            let gate = createServGate({ token: TOKEN })
            gate.attach(one, { external: true })
            gate.route({ method: 'POST', path: '/a', gate: 'login', options: { payload: { timeout } }, handler: () => 'x' })
            await one.start()
            seen.length = 0
            let r = await call(one.info.port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE, 'content-length': '2' }, body: 'x', tail: { ms: 150, body: 'x' } })
            await one.stop({ timeout: 50 })
            assert.equal(brief(r), '200 x')
            assert.ok(seen.includes(2147483647), String(seen))
            assert.deepEqual(seen.filter((v) => v > 2147483647), [])
        }
    })

    it('payload.timeout false and within maxBytes: no timer', async function() {
        let port = await open({ timeout: false, maxBytes: 5 })
        assert.equal(brief(await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x'.repeat(5) })), '200 x')
        assert.deepEqual([seen.includes(60000), seen.includes(1000)], [false, false], String(seen))
    })

    it('a payload.timeout of 1 millisecond is also a timeout', async function() {
        let port = await open({ timeout: 1 })
        await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })
        assert.ok(seen.includes(1001), String(seen))
    })

    it('the limits can not be given from outside', async function() {
        assert.equal(createServGate.length, 1)
        let port = await open(undefined, [{ grace: 1, special: 1, discard: 1 }])
        await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })
        assert.ok(seen.includes(11000) && seen.includes(10000), String(seen))
        for (let k of ['limits', 'grace', 'special', 'discard']) {
            assert.throws(() => createServGate({ token: TOKEN, [k]: 1 }), /^Error: createServGate: invalid opt: must only have keys token, /)
        }
    })

    it('checkTimeoutMs is 10 seconds by default', async function() {
        let gate = createServGate({ verify: async () => true })
        gate.attach(server)
        gate.route({ method: 'GET', path: '/a', gate: 'login', handler: () => 'x' })
        await server.start()
        seen.length = 0
        await call(server.info.port, 'GET', '/a')
        assert.deepEqual(seen.filter((v) => v === 10000).length, 2) //另一個為未知路徑與預檢之時限, 於比對路由前即起算
    })

    it('checkTimeoutMs is used from 1 to 2147483647, and is 10 seconds for any other value', async function() {
        let rows = [
            [1, 1], [2147483647, 2147483647],
            [0, 10000], [-1, 10000], [1.5, 10000], [NaN, 10000], [Infinity, 10000], ['x', 10000], [2147483648, 10000],
        ]
        for (let [checkTimeoutMs, ms] of rows) {
            let gate = createServGate({ verify: () => true, checkTimeoutMs })
            let one = Hapi.server({ port: 0, host: '127.0.0.1' })
            gate.attach(one, { external: true }) //此模式沒有未知路徑之時限, 所見者即檢查時限
            gate.route({ method: 'GET', path: '/a', gate: 'login', handler: () => 'x' })
            await one.start()
            seen.length = 0
            let r = await call(one.info.port, 'GET', '/a')
            await one.stop({ timeout: 50 })
            assert.equal(brief(r), '200 x')
            assert.deepEqual(seen.filter((v) => v === ms).length, 1, `${checkTimeoutMs}: ${seen}`)
        }
    })

    it('no timer of the gate is left after the reply', async function() {
        let count = () => process.getActiveResourcesInfo().filter((v) => v === 'Timeout').length
        let port = await open()
        let n = count()
        await call(port, 'POST', '/a', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })
        await call(port, 'POST', '/a', { headers: BIN_TYPE, body: 'x' })
        await call(port, 'GET', '/nope')
        await server.stop({ timeout: 50 })
        await until(() => count() <= n, 'timers are cleared')
    })

})
