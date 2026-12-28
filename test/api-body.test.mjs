import assert from 'assert/strict'
import fs from 'fs'
import http from 'http'
import http2 from 'http2'
import net from 'net'
import { PassThrough, Readable, Writable } from 'stream'
import { buffer } from 'stream/consumers'
import { pipeline } from 'stream/promises'
import zlib from 'zlib'
import { fileURLToPath } from 'url'
import genGate from '../src/_genGate.mjs'
import { AUTH, BIN_TYPE, F401, F404, F413, JSON_TYPE, LIMITS, TOKEN, brief, call2, fail, genH2, rawCall, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第4節: 本體之讀取、時限與串流路由; 5.1與5.2中與本體有關之列
//時限以短值注入(LIMITS), 正式值由api-limits.test.mjs斷言


let KEEP = { connection: 'keep-alive' }
let F408 = fail(408, 'request timeout', 'bodyTimeout')
let F411 = fail(411, 'content-length is required', 'lengthRequired')
let F415 = fail(415, 'unsupported media type', 'badMediaType')
let F400 = fail(400, 'bad request', 'badRequest')
let ok = () => 'reached'
let bin = { ...AUTH, ...BIN_TYPE }
let form = { ...AUTH, 'content-type': 'multipart/form-data; boundary=b' }
let gz = (text) => zlib.gzipSync(Buffer.from(text))
let uploads = fileURLToPath(new URL('./_tmp/api-body/', import.meta.url)) //payload.output為file者之存放處


//TIMEOUT, 路由之payload.timeout; 其後之寬限即到第一個時限
let TIMEOUT = 100
let ROUTE_LIMIT = TIMEOUT + LIMITS.grace


describe('api-body', function() {
    let kit = useKit()
    let logs = []
    let at = [] //各筆紀錄發生時已到期之最長時限(毫秒), 尚無者為0
    let passed = 0
    let timers = []
    let funLog = (label, safe) => {
        logs.push(safe)
        at.push(passed)
    }
    let reset = () => {
        logs.length = 0
        at.length = 0
        timers.splice(0).forEach(clearTimeout)
    }
    before(() => fs.mkdirSync(uploads, { recursive: true }))
    after(() => fs.rmSync(uploads, { recursive: true, force: true }))
    beforeEach(reset)
    afterEach(reset)

    //ruler, 每個請求開始時(早於關卡)設定與各時限同長之計時器; 與關卡之計時器同在一個事件迴圈, 依到期先後執行, 故不因負載高而誤判
    let ruler = (server) => server.ext('onRequest', (q, h) => {
        passed = 0
        for (let ms of [ROUTE_LIMIT, LIMITS.special, LIMITS.discard, LIMITS.discard + 300]) {
            timers.push(setTimeout(() => {
                passed = ms
            }, ms))
        }
        return h.continue
    })

    //arrived, 請求已到伺服器
    let arrived = () => until(() => timers.length > 0, 'the request')

    //post, 只有POST /a之伺服器: 送一個請求
    let post = (handler, { payload, req = {}, opt = {}, ...cfg } = {}) => {
        return kit.one(handler, { method: 'POST', before: ruler, options: { payload, ...cfg.options }, ...cfg, opt: { funLog, ...opt }, req: { headers: bin, ...req } })
    }

    describe('the body is not read before the gate', function() {

        it('40 MB declared without a token: 401 at once, the connection is closed', async function() {
            for (let payload of [undefined, { output: 'stream' }, { timeout: false }]) {
                reset()
                let r = await post(ok, { payload, req: { headers: { ...KEEP, 'content-length': '40000000' }, body: 'abc', partial: true } })
                assert.deepEqual([brief(r), r.headers.connection, r.n], [F401, 'close', 0])
                assert.deepEqual(at, [0])
            }
        })

        it('a body that is broken, too large or compressed is not looked at before the gate', async function() {
            let payload = { maxBytes: 100, allow: 'application/json' }
            for (let req of [
                { headers: JSON_TYPE, body: '{bad' },
                { headers: BIN_TYPE, body: 'x'.repeat(5000) },
                { headers: { ...JSON_TYPE, 'content-encoding': 'gzip' }, body: 'not gzip' },
                { headers: { 'transfer-encoding': 'chunked' }, body: 'x' },
            ]) {
                let r = await post(ok, { payload, req })
                assert.deepEqual([brief(r), r.n], [F401, 0])
            }
        })

        it('a request without a body keeps the connection when refused', async function() {
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            let r = await m.call('GET', '/a', { headers: KEEP })
            assert.deepEqual([brief(r), r.headers.connection], [F401, 'keep-alive'])
        })

    })

    describe('failures of the body on a route that passed the gate', function() {

        //[名稱, payload設定, 請求, 回覆]
        let rows = [
            ['broken JSON', {}, { headers: { ...AUTH, ...JSON_TYPE }, body: '{bad' }, F400],
            ['JSON with __proto__', {}, { headers: { ...AUTH, ...JSON_TYPE }, body: '{"__proto__":{"a":1}}' }, F400],
            ['a body that is not gzip', {}, { headers: { ...AUTH, ...JSON_TYPE, 'content-encoding': 'gzip' }, body: 'x' }, F400],
            ['a content type that is not allowed', { allow: 'application/json' }, { body: 'x' }, F415],
            ['more than maxBytes', { maxBytes: 1000 }, { body: 'x'.repeat(5000) }, F413],
            ['more than maxBytes after inflate', { maxBytes: 1000 }, { headers: { ...bin, 'content-encoding': 'gzip' }, body: gz('x'.repeat(500000)) }, F413],
        ]
        for (let [name, payload, req, reply] of rows) {
            it(`${name}: the handler is not run`, async function() {
                let r = await post(ok, { payload, req: { ...req, headers: { ...bin, ...req.headers, ...KEEP } } })
                assert.deepEqual([brief(r), r.n, r.headers.connection], [reply, 0, 'keep-alive'])
                assert.deepEqual(logs.map((v) => [v.kind, v.status, v.reason]), [[r.result.kind, r.status, 'thrown']])
                assert.equal(r.result.kind, JSON.parse(r.body).code)
            })
        }

        it('exactly maxBytes is accepted', async function() {
            assert.equal(brief(await post((q) => String(q.payload.length), { payload: { maxBytes: 1000 }, req: { body: 'x'.repeat(1000) } })), '200 1000')
        })

        it('multipart: 1000 parts are accepted, 1001 are refused', async function() {
            let parts = (n) => Array.from({ length: n }, (_, i) => `--b\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\n1\r\n`).join('') + '--b--\r\n'
            let ask = (n) => post((q) => String(Object.keys(q.payload).length), { payload: { multipart: true, maxBytes: 1e7 }, req: { headers: form, body: parts(n) } })
            assert.equal(brief(await ask(1000)), '200 1000')
            assert.equal(brief(await ask(1001)), F400)
        })

        it('a bad cookie is refused before the body is read', async function() {
            let r = await post(ok, { req: { headers: { ...bin, ...KEEP, cookie: 'a="' }, body: 'x' } })
            assert.deepEqual([brief(r), r.n, r.headers.connection], [F400, 0, 'close'])
        })

        it('chunked over maxBytes: what the client gets depends on output', async function() {
            let chunked = { 'transfer-encoding': 'chunked' }
            let part = `--b\r\nContent-Disposition: form-data; name="f"\r\n\r\n${'x'.repeat(5000)}\r\n--b--\r\n`
            for (let [payload, headers, body, reply] of [
                [{}, bin, 'x'.repeat(5000), 'ECONNRESET'],
                [{ parse: false }, bin, 'x'.repeat(5000), 'ECONNRESET'],
                [{ output: 'file', uploads }, bin, 'x'.repeat(5000), F413],
                [{ multipart: true }, form, part, F400],
            ]) {
                let r = await post(ok, { payload: { maxBytes: 1000, ...payload }, req: { headers: { ...headers, ...chunked }, body } })
                assert.deepEqual([brief(r), r.n], [reply, 0], JSON.stringify(payload))
            }
        })

        it('chunked over maxBytes: the connection is ended', async function() {
            let r = await post(ok, { payload: { maxBytes: 1000 }, req: { headers: { ...bin, 'transfer-encoding': 'chunked' }, body: 'x'.repeat(5000) } })
            assert.deepEqual([r.status, r.n, r.result], ['ECONNRESET', 0, { gate: 'login', kind: 'aborted', status: 499 }])
            assert.deepEqual(logs, [{ kind: 'aborted', reason: 'the connection is ended before the reply is sent', reasonCode: 'connectionEnded', status: 499, route: 'POST /a' }])
        })

        it('a client that leaves while sending', async function() {
            let r = await post(ok, { payload: { timeout: false }, req: { headers: { ...bin, 'content-length': '50' }, body: 'x', partial: true, leave: arrived } })
            assert.deepEqual([r.status, r.n, r.result], ['HANG', 0, { gate: 'login', kind: 'aborted', status: 499 }])
            assert.deepEqual(logs.map((v) => v.kind), ['aborted'])
        })

    })

    describe('limits of receiving the body', function() {
        let stalled = { headers: { ...bin, 'content-length': '50' }, body: 'abc', partial: true }

        it('payload.timeout plus the grace: the connection is ended when the rest does not arrive', async function() {
            for (let gate of ['login', 'public']) {
                reset()
                let r = await post(ok, { gate, payload: { timeout: TIMEOUT }, req: stalled })
                assert.deepEqual([r.status, r.n, r.result], ['ECONNRESET', 0, { gate, kind: 'bodyTimeout', status: 499 }])
                assert.deepEqual(at, [ROUTE_LIMIT])
                assert.deepEqual(logs, [{ kind: 'bodyTimeout', reason: 'the body is not received in time', reasonCode: 'bodyNotReceived', status: 499, route: 'POST /a' }])
            }
        })

        it('the same limit is used for output file and for multipart, which have no limit in hapi', async function() {
            for (let [payload, headers] of [[{ output: 'file', uploads }, bin], [{ multipart: true }, form], [{ multipart: { output: 'file' }, uploads }, form]]) {
                reset()
                let r = await post(ok, { payload: { timeout: TIMEOUT, ...payload }, req: { ...stalled, headers: { ...headers, 'content-length': '50' }, body: '--b' } })
                assert.deepEqual([r.status, r.n, r.result.kind, at], ['ECONNRESET', 0, 'bodyTimeout', [ROUTE_LIMIT]], JSON.stringify(payload))
            }
        })

        it('a client that leaves before the limit is reported once, as aborted', async function() {
            for (let payload of [{ timeout: 400 }, { timeout: false, maxBytes: 10 }]) {
                reset()
                let r = await post(ok, { payload, req: { ...stalled, leave: arrived } })
                assert.deepEqual([r.status, r.n, r.result.kind], ['HANG', 0, 'aborted'])
                await sleep(LIMITS.discard + 100)
                assert.deepEqual(logs.map((v) => v.kind), ['aborted'])
            }
        })

        it('payload.timeout and the rest arrives within the grace: 408', async function() {
            let r = await post(ok, { limits: { ...LIMITS, grace: 5000 }, payload: { timeout: TIMEOUT }, req: { headers: { ...bin, ...KEEP, 'content-length': '6' }, body: 'abc', tail: { ms: 220, body: 'def' } } })
            assert.deepEqual([brief(r), r.n, r.headers.connection, r.result.kind], [F408, 0, 'keep-alive', 'bodyTimeout'])
            assert.deepEqual(logs.map((v) => v.status), [408])
        })

        it('over maxBytes and stalled: ended by payload.timeout plus the grace', async function() {
            let r = await post(ok, { payload: { timeout: TIMEOUT, maxBytes: 10 }, req: stalled })
            assert.deepEqual([r.status, r.n, r.result.kind], ['ECONNRESET', 0, 'bodyTimeout'])
            assert.deepEqual(at, [ROUTE_LIMIT])
        })

        it('payload.timeout false and over maxBytes: ended by the discard limit', async function() {
            let r = await post(ok, { payload: { timeout: false, maxBytes: 10 }, req: stalled })
            assert.deepEqual([r.status, r.n, r.result.kind], ['ECONNRESET', 0, 'bodyTimeout'])
            assert.deepEqual(at, [LIMITS.discard])
        })

        for (let [mode, attach] of [['self', undefined], ['external', { external: true }]]) {
            it(`${mode}: reached while an own onPreResponse is still running: the connection is ended, with one record and the same result`, async function() {
                //回覆尚未到關卡之出口, 本體時限即到期: 其後才到出口者不再記錄, 亦不改變結果
                let before = (server) => server.ext('onPreResponse', async (q, h) => {
                    await until(() => q.raw.res.destroyed || q.raw.res.stream?.destroyed, 'the end of the connection')
                    return h.continue
                })
                let head = ['POST /a HTTP/1.1', 'Host: h.test', `Authorization: Bearer ${TOKEN}`, 'Content-Type: application/json']
                let raw = (lines, body) => (port) => rawCall(port, [...head, ...lines], body).catch(() => ({ status: NaN, body: '' })) //伺服器中斷連線
                let early = { timeout: { server: 50 }, payload: { timeout: TIMEOUT } }
                let rows = {
                    'options.timeout.server': [early, undefined, raw(['Content-Length: 9'], '{'), 'NaN'],
                    'content that is not legal': [{ payload: { timeout: TIMEOUT } }, undefined, raw(['Transfer-Encoding: chunked'], '1\r\n{\r\nzz\r\n'), 'NaN'],
                    'options.timeout.server on HTTP/2': [early, genH2(), (port) => call2(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{', stay: true }), 'NONE'],
                    'no other failure': [{ payload: { timeout: TIMEOUT } }, undefined, raw(['Content-Length: 9'], '{'), 'NaN'],
                }
                for (let [name, [options, serverOpt, send, reply]] of Object.entries(rows)) {
                    reset()
                    let m = await kit.start({ attach, before, serverOpt, opt: { funLog }, defs: { method: 'POST', path: '/a', gate: 'login', options, handler: ok } })
                    let r = await send(m.port)
                    await until(() => m.results.length > 0, `the result, ${name}`)
                    await sleep(50)
                    assert.deepEqual([brief(r), m.results], [reply, [{ gate: 'login', kind: 'bodyTimeout', status: 499 }]], name)
                    assert.deepEqual(logs.filter((v) => v.kind !== undefined), [{ kind: 'bodyTimeout', reason: 'the body is not received in time', reasonCode: 'bodyNotReceived', status: 499, route: 'POST /a' }], name)
                }
            })
        }

        describe('payload.timeout false: a body that is already refused is dropped within the discard limit', function() {
            let big = gz('x'.repeat(500000))
            let rows = {
                'a content type that is not allowed': [{ allow: 'application/json' }, bin, 'abc'],
                'over maxBytes after inflate': [{ maxBytes: 1000 }, { ...bin, 'content-encoding': 'gzip', 'content-length': '900' }, big],
                'output file over maxBytes': [{ maxBytes: 100, output: 'file', uploads }, { ...bin, 'transfer-encoding': 'chunked' }, 'x'.repeat(5000)],
                'multipart that is not turned on': [{}, form, '--b\r\n'],
                'multipart without a boundary': [{ multipart: true }, { ...AUTH, 'content-type': 'multipart/form-data' }, '--b\r\n'],
                'multipart with a broken part': [{ multipart: true }, form, '--b\r\nbroken\r\n\r\n1\r\n'],
            }
            for (let [name, [payload, headers, body]] of Object.entries(rows)) {
                it(name, async function() {
                    assert.ok(body.length < 900 || headers['transfer-encoding'] === 'chunked')
                    let length = headers['transfer-encoding'] === 'chunked' ? {} : { 'content-length': '900' }
                    let r = await post(ok, { payload: { timeout: false, ...payload }, req: { headers: { ...length, ...headers }, body, partial: true } })
                    assert.deepEqual([r.status, r.n, r.result], ['ECONNRESET', 0, { gate: 'login', kind: 'bodyTimeout', status: 499 }])
                    assert.deepEqual([logs.length, at], [1, [LIMITS.discard]])
                })
            }
        })

        it('payload.timeout false: a slow upload that is still accepted has no limit, whatever the output is', async function() {
            let ms = LIMITS.discard + 200
            let part = '--b\r\nContent-Disposition: form-data; name="f"\r\n\r\nabc'
            let zip = gz('abcdef')
            for (let [payload, headers, a, b, handler, reply] of [
                [{ output: 'file', uploads }, bin, 'abc', 'def', (q) => String(q.payload.bytes), '200 6'],
                [{ multipart: true }, form, part, 'def\r\n--b--\r\n', (q) => q.payload.f, '200 abcdef'],
                [{}, { ...bin, 'content-encoding': 'gzip' }, zip.subarray(0, 15), zip.subarray(15), (q) => String(q.payload), '200 abcdef'],
                [{}, { ...AUTH, 'content-type': 'a/b' }, 'abc', 'def', ok, F415], //沒有設allow而hapi不認得之型別, 收完才判定
            ]) {
                let r = await post(handler, { payload: { timeout: false, ...payload }, req: { headers: { ...headers, 'content-length': String(a.length + b.length) }, body: a, tail: { ms, body: b } } })
                assert.equal(brief(r), reply, JSON.stringify([payload, headers]))
            }
            assert.deepEqual(logs.map((v) => v.kind), ['badMediaType'])
        })

        it('payload.timeout false and over maxBytes: 413 when all of it arrives in time', async function() {
            let r = await post(ok, { limits: { ...LIMITS, discard: 5000 }, payload: { timeout: false, maxBytes: 4 }, req: { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: 400, body: 'def' } } })
            assert.deepEqual([brief(r), r.n], [F413, 0])
        })

        it('payload.timeout false and within maxBytes: no limit', async function() {
            let ms = LIMITS.discard + 200
            for (let maxBytes of [6, 1000]) {
                let r = await post((q) => String(q.payload), { payload: { timeout: false, maxBytes }, req: { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms, body: 'def' } } })
                assert.equal(brief(r), '200 abcdef')
            }
        })

        it('an unknown path and preflight: ended by the special limit', async function() {
            let m = await kit.start({ before: ruler, opt: { funLog, allowedOrigins: '*' }, defs: { method: 'POST', path: '/a', gate: 'login', handler: ok } })
            for (let [method, path] of [['POST', '/nope'], ['OPTIONS', '/a']]) {
                reset()
                let r = await m.call(method, path, { ...stalled, headers: { ...stalled.headers, 'origin': 'https://a.b', 'access-control-request-method': 'POST' } })
                assert.equal(r.status, 'ECONNRESET')
                assert.equal(at[0], LIMITS.special)
                assert.deepEqual(logs[0], { kind: 'bodyTimeout', reason: 'the body is not received in time', reasonCode: 'bodyNotReceived', status: 499, route: '(no route)' })
            }
        })

        it('an own onRequest slower than the special limit is not cut, and the limit starts again until the route is known', async function() {
            let after = (server) => server.ext('onRequest', async (q, h) => {
                await sleep(LIMITS.special + 200)
                return h.continue
            })
            let m = await kit.start({ before: ruler, after, opt: { funLog }, defs: { method: 'POST', path: '/a', gate: 'login', handler: (q) => String(q.payload) } })
            let r = await m.call('POST', '/a', { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: LIMITS.special + 400, body: 'def' } })
            assert.deepEqual([brief(r), logs], ['200 abcdef', []])
            reset()
            r = await m.call('POST', '/nope', stalled)
            assert.deepEqual([r.status, logs.map((v) => v.kind), at], ['ECONNRESET', ['bodyTimeout'], [2 * LIMITS.special]])
        })

        it('an unknown path whose body arrives in time: 404, the connection is kept', async function() {
            let m = await kit.start({ limits: { ...LIMITS, special: 5000 } })
            let r = await m.call('POST', '/nope', { headers: { ...KEEP, 'content-length': '6' }, body: 'abc', tail: { ms: 200, body: 'def' } })
            assert.deepEqual([brief(r), r.headers.connection], [F404, 'keep-alive'])
        })

        it('an unknown path: nothing more is reported after the reply', async function() {
            let m = await kit.start({ opt: { funLog } })
            assert.equal(brief(await m.call('POST', '/nope', { body: 'abc' })), F404)
            await until(() => logs.length > 0, 'the log')
            await sleep(LIMITS.special + 100)
            assert.deepEqual(logs.map((v) => v.kind), ['notFound'])
        })

        it('a check slower than the special limit is not cut by it', async function() {
            let verify = async () => {
                await sleep(LIMITS.special + 150)
                return true
            }
            let r = await post((q) => String(q.payload), { opt: { verify }, req: { headers: { ...bin, 'content-length': '3' }, body: 'abc' } })
            assert.equal(brief(r), '200 abc')
            r = await post((q) => String(q.payload), { opt: { verify }, req: { headers: { ...bin, 'content-length': '40000' }, body: 'a'.repeat(20000), tail: { ms: 200, body: 'a'.repeat(20000) } } })
            assert.equal(r.status, 200)
        })

        it('an own auth strategy slower than the limit is not cut, also when it listens to the raw request', async function() {
            //驗證機制於關卡之後、讀本體之前執行: 時限自hapi開始讀本體才起算, 監聽其他事件不算開始
            let timeout = 300
            let ms = timeout + LIMITS.grace + 200
            let before = (server) => {
                let authenticate = async (q, h) => {
                    q.raw.req.on('close', () => {})
                    await sleep(ms)
                    return h.authenticated({ credentials: {} })
                }
                server.auth.scheme('slow', () => ({ authenticate }))
                server.auth.strategy('slow', 'slow')
            }
            let r = await post((q) => String(q.payload), { before, options: { auth: 'slow', payload: { timeout } }, req: { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: ms + 50, body: 'def' } } })
            assert.deepEqual([brief(r), logs], ['200 abcdef', []])
        })

        describe('req.payload set by an own function before the body is read: hapi drops the body, within the same limit', function() {
            //places, 可於讀本體之前先設req.payload之各處; 由x-place標頭指定. x-mine標頭為request者, 設為原始請求本身
            let mine = (q) => {
                q.payload = q.headers['x-mine'] === 'request' ? q.raw.req : { mine: 1 }
            }
            let places = ['onRequest', 'verify', 'onPreAuth']
            let at1 = (place) => (q) => q.headers['x-place'] === place && mine(q)
            let open = (cfg) => kit.start({
                before: (server) => {
                    ruler(server)
                    server.ext('onRequest', (q, h) => {
                        at1('onRequest')(q)
                        return h.continue
                    })
                },
                after: (server) => server.ext('onPreAuth', (q, h) => {
                    at1('onPreAuth')(q)
                    return h.continue
                }),
                defs: Object.entries({ '/data': {}, '/file': { output: 'file', uploads }, '/stream': { output: 'stream' } }).map(([path, payload]) => ({
                    method: 'POST',
                    path,
                    gate: 'login',
                    options: { payload: { timeout: TIMEOUT, ...payload } },
                    handler: (q) => q.payload === q.raw.req ? 'request' : JSON.stringify(q.payload),
                })),
                ...cfg,
                opt: {
                    funLog,
                    verify: ({ req }) => {
                        at1('verify')(req)
                        return true
                    },
                },
            })
            let paths = ['/data', '/file', '/stream']
            let all = paths.flatMap((path) => places.map((place) => [path, place]))

            it('HTTP/1.1: the connection of a client that stalls is ended, and the handler is not run', async function() {
                let m = await open()
                for (let place of places) {
                    reset()
                    m.results.length = 0
                    let r = await m.call('POST', '/data', { ...stalled, headers: { ...stalled.headers, 'x-place': place } })
                    await until(() => m.results.length > 0, place)
                    assert.deepEqual([r.status, m.results, at], ['ECONNRESET', [{ gate: 'login', kind: 'bodyTimeout', status: 499 }], [ROUTE_LIMIT]], place)
                }
                reset()
                m.results.length = 0
                let replies = await Promise.all(all.map(([path, place]) => m.call('POST', path, { ...stalled, headers: { ...stalled.headers, 'x-place': place } })))
                await until(() => m.results.length === all.length, 'the results')
                assert.deepEqual(replies.map((r, i) => [...all[i], r.status]), all.map((v) => [...v, 'ECONNRESET']))
                assert.deepEqual([m.results.map((v) => v.kind), logs.map((v) => v.kind)], [all.map(() => 'bodyTimeout'), all.map(() => 'bodyTimeout')])
            })

            it('HTTP/2: hapi goes on without the rest of the body, so the handler is run with that payload', async function() {
                let m = await open({ serverOpt: genH2() })
                let replies = await Promise.all(all.map(([path, place]) => call2(m.port, 'POST', path, { headers: { ...stalled.headers, 'x-place': place }, body: 'abc', stay: true })))
                assert.deepEqual(replies.map((r, i) => [...all[i], brief(r), r.rst, r.isHang]), all.map((v) => [...v, '200 {"mine":1}', 0, undefined]))
                await until(() => m.results.length === all.length, 'the results')
                assert.deepEqual([m.results.map((v) => [v.kind, v.status]), logs], [all.map(() => ['', 200]), []])
            })

            it('the request itself set as req.payload is within the same limit', async function() {
                let headers = { ...stalled.headers, 'x-mine': 'request' }
                let m = await open()
                let replies = await Promise.all(all.map(([path, place]) => m.call('POST', path, { ...stalled, headers: { ...headers, 'x-place': place } })))
                await until(() => m.results.length === all.length && logs.length === all.length, 'the results')
                assert.deepEqual(replies.map((r, i) => [...all[i], r.status]), all.map((v) => [...v, 'ECONNRESET']))
                assert.deepEqual([m.results.map((v) => v.kind), logs.map((v) => v.kind)], [all.map(() => 'bodyTimeout'), all.map(() => 'bodyTimeout')])

                reset()
                m = await open({ serverOpt: genH2() })
                replies = await Promise.all(all.map(([path, place]) => call2(m.port, 'POST', path, { headers: { ...headers, 'x-place': place }, body: 'abc', stay: true })))
                assert.deepEqual(replies.map((r, i) => [...all[i], brief(r), r.rst, r.isHang]), all.map((v) => [...v, '200 request', 0, undefined]))
                await until(() => m.results.length === all.length, 'the results')
                assert.deepEqual([m.results.map((v) => [v.kind, v.status]), logs], [all.map(() => ['', 200]), []])
            })

            it('a body that arrives in time is not cut, also when the handler is slow', async function() {
                let defs = paths.map((path) => ({
                    method: 'POST',
                    path,
                    gate: 'login',
                    options: { payload: { timeout: TIMEOUT, output: path.slice(1), uploads } },
                    handler: async (q) => {
                        await sleep(ROUTE_LIMIT + 200)
                        return JSON.stringify(q.payload)
                    },
                }))
                for (let serverOpt of [undefined, genH2()]) {
                    let m = await open({ serverOpt, defs })
                    let ask = ([path, place]) => {
                        let req = { headers: { ...bin, 'content-length': '3', 'x-place': place }, body: 'abc' }
                        return serverOpt === undefined ? m.call('POST', path, req) : call2(m.port, 'POST', path, req)
                    }
                    let replies = await Promise.all(all.map(ask))
                    assert.deepEqual(replies.map((r, i) => [...all[i], brief(r)]), all.map((v) => [...v, '200 {"mine":1}']))
                    assert.deepEqual(logs, [])
                }
            })
        })

        it('a handler slower than the limit is not cut', async function() {
            let r = await post(async () => {
                await sleep(100 + LIMITS.grace + 200)
                return 'done'
            }, { payload: { timeout: 100 }, req: { body: 'abc' } })
            assert.equal(brief(r), '200 done')
        })

        it('a slow reply after a body that was refused is not cut', async function() {
            //驗證函數之failAction很慢: 本體已收完, 時限到期時不得中斷
            let failAction = async (q, h) => {
                await sleep(100 + LIMITS.grace + 200)
                return h.response('late').code(422).takeover()
            }
            let validate = {
                payload: () => {
                    throw new Error('x')
                },
                failAction,
            }
            let r = await post(ok, { options: { payload: { timeout: 100 }, validate }, req: { body: 'abc' } })
            assert.deepEqual([brief(r), r.n], ['422 late', 0])
        })

        it('the next request on the same connection is not cut by the limit of the previous one', async function() {
            let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: 'login', options: { payload: { timeout: 100 } }, handler: (q) => String(q.payload) } })
            let s = ''
            let count = () => (s.match(/HTTP\/1\.1 200/g) || []).length
            let one = `POST /a HTTP/1.1\r\nHost: a\r\nAuthorization: ${AUTH.authorization}\r\nContent-Type: text/plain\r\nContent-Length: 3\r\n\r\nabc`
            let sock = net.connect(m.port, '127.0.0.1', () => sock.write(one))
            sock.on('data', (d) => {
                s += d
            })
            sock.on('error', () => {})
            await until(() => count() === 1, 'the first reply')
            await sleep(100 + LIMITS.grace + 100)
            sock.write(one)
            await until(() => count() === 2 || sock.destroyed, 'the second reply')
            sock.destroy()
            assert.equal(count(), 2)
        })

    })

    describe('stream routes', function() {
        let payload = { output: 'stream', maxBytes: 1000 }
        let count = async (q) => {
            let n = 0
            for await (let c of q.payload) {
                n += c.length
            }
            return `got ${n}`
        }

        it('a body with content-length within maxBytes is given as a stream', async function() {
            assert.equal(brief(await post(count, { payload, req: { body: 'x'.repeat(1000) } })), '200 got 1000')
            assert.equal(brief(await post(count, { payload, req: { headers: AUTH } })), '200 got 0')
        })

        it('without content-length: 411 and the connection is closed', async function() {
            for (let parse of [true, false, 'gunzip']) {
                let r = await post(count, { payload: { ...payload, parse }, req: { headers: { ...bin, ...KEEP, 'transfer-encoding': 'chunked' }, body: 'x' } })
                assert.deepEqual([brief(r), r.n, r.headers.connection], [F411, 0, 'close'])
                assert.equal(r.result.kind, 'lengthRequired')
            }
            assert.deepEqual(logs[0], { kind: 'lengthRequired', reason: 'refused by headers', reasonCode: 'badHeaders', status: 411, route: 'POST /a' })
        })

        it('content-encoding: 415 and the connection is closed', async function() {
            let gz = zlib.gzipSync(Buffer.alloc(5000, 97))
            for (let parse of [true, 'gunzip']) {
                let r = await post(count, { payload: { ...payload, parse }, req: { headers: { ...bin, ...KEEP, 'content-encoding': 'gzip' }, body: gz } })
                assert.deepEqual([brief(r), r.n, r.headers.connection], [F415, 0, 'close'])
            }
        })

        it('content-encoding is passed on as it is when parse is false', async function() {
            let gz = zlib.gzipSync(Buffer.alloc(5000, 97))
            assert.equal(brief(await post(count, { payload: { ...payload, parse: false }, req: { headers: { ...bin, 'content-encoding': 'gzip' }, body: gz } })), `200 got ${gz.length}`)
        })

        it('more than maxBytes: 413 by the header', async function() {
            let r = await post(count, { payload, req: { body: 'x'.repeat(1001) } })
            assert.deepEqual([brief(r), r.n], [F413, 0])
        })

        it('a slow upload is not cut after the handler starts', async function() {
            let r = await post(count, { payload: { ...payload, timeout: 100 }, req: { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: 100 + LIMITS.grace + 200, body: 'def' } } })
            assert.equal(brief(r), '200 got 6')
        })

        it('a slow upload is not cut while an own function before the handler is slow', async function() {
            let slow = async (q, h) => {
                await sleep(ROUTE_LIMIT + 200)
                return h.continue
            }
            let pre = async () => {
                await sleep(ROUTE_LIMIT + 200)
                return null
            }
            for (let options of [{ ext: { onPostAuth: { method: slow } } }, { ext: { onPreHandler: { method: slow } } }, { pre: [pre] }]) {
                let r = await post(count, { options: { ...options, payload: { ...payload, timeout: TIMEOUT } }, req: { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: ROUTE_LIMIT + 400, body: 'def' } } })
                assert.equal(brief(r), '200 got 6', Object.keys(options)[0])
            }
        })

        //reads, 讀完一個串流而得其長度之各種寫法: 原始請求上所掛之監聽種類不同, for await與readable和hapi丟棄本體時相同
        let reads = {
            'for await': async (s) => {
                let n = 0
                for await (let c of s) {
                    n += c.length
                }
                return n
            },
            'on data': (s) => new Promise((resolve, reject) => {
                let n = 0
                s.on('data', (c) => {
                    n += c.length
                })
                s.on('end', () => resolve(n))
                s.on('error', reject)
            }),
            'on readable': (s) => new Promise((resolve, reject) => {
                let n = 0
                s.on('readable', () => {
                    for (let c = s.read(); c !== null; c = s.read()) {
                        n += c.length
                    }
                })
                s.on('end', () => resolve(n))
                s.on('error', reject)
            }),
            'pipe': (s) => reads['for await'](s.pipe(new PassThrough())),
            'toArray': async (s) => (await s.toArray()).reduce((n, c) => n + c.length, 0),
        }

        for (let mode of ['HTTP/1.1', 'HTTP/2']) {

            it(`${mode}: a slow upload is not cut wherever and however it is read`, async function() {
                //讀於處理函數之前者, 關卡須分辨是路由在讀, 還是hapi在丟棄本體
                let count = (read) => async (q, h) => {
                    q.app.n = await read(q.payload)
                    return h.continue
                }
                let places = {
                    'server onPostAuth': () => ({}),
                    'route onPostAuth': (read) => ({ ext: { onPostAuth: { method: count(read) } } }),
                    'route onPreHandler': (read) => ({ ext: { onPreHandler: { method: count(read) } } }),
                    'pre': (read) => ({ pre: [count(read)] }),
                    'handler': () => ({}),
                }
                let defs = Object.entries(places).flatMap(([place, make], i) => Object.values(reads).flatMap((read, j) => ['', '/peek'].map((peek) => ({
                    method: 'POST',
                    path: `/${i}/${j}${peek}`,
                    gate: 'login',
                    options: { ...make(read), app: { place, read }, payload: { ...payload, timeout: TIMEOUT } },
                    handler: async (q) => `got ${place === 'handler' ? await read(q.payload) : q.app.n}`,
                }))))
                let after = (server) => {
                    server.ext('onPreAuth', (q, h) => {
                        if (q.path.endsWith('/peek')) { //有此監聽者, hapi交出之req.payload為另一個串流而不是原始請求
                            q.events.on('peek', () => {})
                        }
                        return h.continue
                    })
                    server.ext('onPostAuth', (q, h) => {
                        let { place, read } = q.route.settings.app
                        assert.equal(q.payload === q.raw.req, !q.path.endsWith('/peek'))
                        return place === 'server onPostAuth' ? count(read)(q, h) : h.continue
                    })
                }
                let m = await kit.start({ after, opt: { funLog }, serverOpt: mode === 'HTTP/2' ? genH2() : undefined, defs })
                let ask = (path) => {
                    let req = { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: ROUTE_LIMIT + 200, body: 'def' } }
                    return mode === 'HTTP/2' ? call2(m.port, 'POST', path, req) : m.call('POST', path, req)
                }
                let paths = defs.map((v) => v.path)
                let replies = await Promise.all(paths.map(ask))
                assert.deepEqual(replies.map((r, i) => [paths[i], brief(r)]), paths.map((v) => [v, '200 got 6']))
                assert.deepEqual([paths.length, logs], [50, []])
            })

            it(`${mode}: the same when an own function replaces req.payload before it reads`, async function() {
                //sets, 取出原串流後改寫req.payload, 回傳其後要讀者: 前兩種直接讀原串流, 後一種讀包裝者(開始讀取時才讀原串流)
                let sets = {
                    'null': (q) => {
                        let src = q.payload
                        q.payload = null
                        return src
                    },
                    'an object': (q) => {
                        let src = q.payload
                        q.payload = { name: 'a' }
                        return src
                    },
                    'a wrapper': (q) => {
                        let src = q.payload
                        q.payload = Readable.from((async function* () {
                            yield * src
                        })())
                        return q.payload
                    },
                }
                let genExt = (set, read) => ({
                    method: async (q, h) => {
                        q.app.n = await read(set(q))
                        return h.continue
                    },
                })
                let places = ['server onPostAuth before gate.route', 'route onPostAuth', 'route onPreHandler']
                let defs = places.flatMap((place, i) => Object.values(sets).flatMap((set, j) => Object.values(reads).map((read, k) => {
                    let ext = genExt(set, read)
                    let exts = [{}, { ext: { onPostAuth: ext } }, { ext: { onPreHandler: ext } }]
                    return {
                        method: 'POST',
                        path: `/${i}/${j}/${k}`,
                        gate: 'login',
                        options: { ...exts[i], app: { ext: i === 0 ? ext : null }, payload: { ...payload, timeout: TIMEOUT } },
                        handler: (q) => `got ${q.app.n}`,
                    }
                })))
                let before = (server) => server.ext('onPostAuth', (q, h) => {
                    let { ext } = q.route.settings.app
                    return ext === null ? h.continue : ext.method(q, h)
                })
                let m = await kit.start({ before, opt: { funLog }, serverOpt: mode === 'HTTP/2' ? genH2() : undefined, defs })
                let replies = await Promise.all(defs.map(({ path }) => {
                    let req = { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: ROUTE_LIMIT + 200, body: 'def' } }
                    return mode === 'HTTP/2' ? call2(m.port, 'POST', path, req) : m.call('POST', path, req)
                }))
                assert.deepEqual(replies.map((r, i) => [defs[i].path, brief(r)]), defs.map((v) => [v.path, '200 got 6']))
                assert.deepEqual([defs.length, logs], [45, []])
            })

        }

        describe('a GET or HEAD request with a body, on a route for GET or for every method', function() {
            //hapi不讀亦不丟棄此兩種方法之本體: 讀者必為使用端, 不受本體時限約束
            let places = ['server onPostAuth', 'route onPostAuth', 'route onPreHandler', 'handler']
            let count = (read) => async (q, h) => {
                q.app.n = await read(q.raw.req)
                return h.continue
            }
            let genDef = (path, place, read, options = {}, method = '*') => {
                let exts = { 'route onPostAuth': { onPostAuth: { method: count(read) } }, 'route onPreHandler': { onPreHandler: { method: count(read) } } }
                let payload = method === 'GET' ? {} : { payload: { timeout: TIMEOUT } } //GET之路由, hapi不接受payload設定
                return {
                    method,
                    path,
                    gate: 'login',
                    options: { ext: exts[place] || {}, app: { place, read }, ...payload, ...options },
                    handler: async (q, h) => h.response('done').header('x-n', String(place === 'handler' ? await read(q.raw.req) : q.app.n)),
                }
            }
            let after = (server) => server.ext('onPostAuth', (q, h) => {
                let { place, read } = q.route.settings.app
                return place === 'server onPostAuth' ? count(read)(q, h) : h.continue
            })
            let ask = (m, mode, method, path, req) => mode === 'HTTP/2' ? call2(m.port, method, path, req) : m.call(method, path, req)

            for (let mode of ['HTTP/1.1', 'HTTP/2']) {

                it(`${mode}: a slow upload is not cut wherever and however it is read`, async function() {
                    let defs = places.flatMap((place, i) => [
                        ...Object.values(reads).map((read, j) => genDef(`/${i}/${j}`, place, read)),
                        genDef(`/${i}/get`, place, reads['for await'], {}, 'GET'), //GET之路由亦處理HEAD
                    ])
                    let m = await kit.start({ after, opt: { funLog }, serverOpt: mode === 'HTTP/2' ? genH2() : undefined, defs })
                    let rows = defs.flatMap(({ path }) => ['GET', 'HEAD'].map((method) => [method, path]))
                    let req = { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: LIMITS.discard + 200, body: 'def' } } //大於各本體時限: GET之路由沒有payload設定, 若受約束則為discard
                    let replies = await Promise.all(rows.map(([method, path]) => ask(m, mode, method, path, req)))
                    assert.deepEqual(replies.map((r, i) => [...rows[i], r.status, r.headers['x-n']]), rows.map((v) => [...v, 200, '6']))
                    assert.deepEqual([rows.length, logs], [48, []])
                })

                it(`${mode}: one that stalls is ended by options.timeout.server, and one that nobody reads is answered at once`, async function() {
                    let server = LIMITS.discard + 400 //大於各本體時限: 若仍受其約束, 會先被中斷
                    let read = reads['for await']
                    let rows = [...places.map((place) => ['*', place]), ['GET', 'route onPostAuth']]
                    let defs = rows.map(([method, place], i) => genDef(`/${i}`, place, read, { timeout: { server } }, method))
                    let nones = ['*', 'GET'].map((method, i) => ({ method, path: `/none/${i}`, gate: 'login', options: { app: {} }, handler: ok }))
                    let m = await kit.start({ after, before: ruler, opt: { funLog }, serverOpt: mode === 'HTTP/2' ? genH2() : undefined, defs: [...defs, ...nones] })
                    let req = { headers: { ...bin, 'content-length': '50' }, body: 'abc', partial: true, stay: true }
                    for (let [i, { path }] of defs.entries()) {
                        let tag = rows[i].join(' ')
                        reset()
                        m.results.length = 0
                        let r = await ask(m, mode, 'GET', path, req)
                        await until(() => m.results.length > 0, tag)
                        assert.equal(brief(r), fail(503, 'service unavailable', 'unavailable'), tag)
                        assert.deepEqual([m.results, logs.map((v) => [v.kind, v.reason]), at], [[{ gate: 'login', kind: 'unavailable', status: 503 }], [['unavailable', 'timeout.server reached']], [LIMITS.discard + 300]], tag)
                    }
                    reset()
                    for (let { method, path } of nones) {
                        assert.equal(brief(await ask(m, mode, 'GET', path, req)), '200 reached', method)
                    }
                    assert.deepEqual(logs, [])
                })

            }

            it('HTTP/1.1: one that stalls is also ended by requestTimeout of the listener', async function() {
                let limit = LIMITS.discard + 2000 //自請求開始起算, 對照之計時器自onRequest起算: 差距須大於負載高時兩者起點之差
                let listener = http.createServer({ requestTimeout: limit, headersTimeout: limit, connectionsCheckingInterval: 100 })
                let m = await kit.start({ before: ruler, opt: { funLog }, serverOpt: { listener, tls: false }, defs: genDef('/a', 'route onPostAuth', reads['for await']) })
                let r = await m.call('GET', '/a', { headers: { ...bin, 'content-length': '50' }, body: 'abc', partial: true })
                await until(() => m.results.length > 0, 'the result')
                assert.deepEqual([brief(r), m.results, at], [F400, [{ gate: 'login', kind: 'badRequest', status: 400 }], [LIMITS.discard + 300]])
                assert.equal(kit.newServer().listener.requestTimeout, 300000) //hapi自建之監聽器: Node之預設值, 見README
            })
        })

        it('a slow upload is not cut when req.payload was replaced and the handler is the first to read the request', async function() {
            //以產生器包裝者, 開始讀時才掛上監聽, 此時req.payload已不是原始請求
            let onPostAuth = {
                method: (q, h) => {
                    let src = q.payload
                    q.payload = (async function* () {
                        yield * src
                    })()
                    return h.continue
                },
            }
            for (let serverOpt of [undefined, genH2()]) {
                let m = await kit.start({ serverOpt, opt: { funLog }, defs: { method: 'POST', path: '/a', gate: 'login', options: { ext: { onPostAuth }, payload: { ...payload, timeout: TIMEOUT } }, handler: count } })
                let req = { headers: { ...bin, 'content-length': '6' }, body: 'abc', tail: { ms: ROUTE_LIMIT + 200, body: 'def' } }
                let r = await (serverOpt === undefined ? m.call('POST', '/a', req) : call2(m.port, 'POST', '/a', req))
                assert.deepEqual([brief(r), logs], ['200 got 6', []])
            }
        })

        it('a stream route that hapi refuses drops the rest within the limit', async function() {
            let r = await post(count, { payload: { ...payload, timeout: TIMEOUT, allow: 'application/json' }, req: { headers: { ...bin, 'content-length': '50' }, body: 'abc', partial: true } })
            assert.deepEqual([r.status, r.n, r.result.kind, at], ['ECONNRESET', 0, 'bodyTimeout', [ROUTE_LIMIT]])
        })

        it('a GET or HEAD request of a route for every method does not need content-length', async function() {
            let m = await kit.start({ defs: { method: '*', path: '/a', gate: 'login', options: { payload: { output: 'stream' } }, handler: ok } })
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), '200 reached')
            assert.equal((await m.call('HEAD', '/a', { headers: AUTH })).status, 200)
            for (let method of ['GET', 'HEAD']) { //hapi不讀此兩種方法之本體
                assert.equal((await m.call(method, '/a', { headers: { ...AUTH, 'transfer-encoding': 'chunked' }, body: 'x' })).status, 200, method)
            }
            assert.equal(brief(await m.call('PUT', '/a', { headers: { ...AUTH, 'transfer-encoding': 'chunked' }, body: 'x' })), F411)
        })

    })

    describe('raw requests', function() {

        //raw, 直接寫出文字, 回傳所收到之第一行
        let raw = async (port, text) => {
            let s = ''
            let sock = net.connect(port, '127.0.0.1', () => sock.write(text))
            sock.on('data', (d) => {
                s += d
            })
            sock.on('error', () => {})
            await until(() => s.includes('\r\n') || sock.destroyed, 'the first line')
            sock.destroy()
            return s.split('\r\n')[0]
        }

        it('repeated content-length and content-length with chunked are refused by Node', async function() {
            let n = 0
            let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: 'login', handler: () => ++n } })
            let head = `POST /a HTTP/1.1\r\nHost: a\r\nAuthorization: ${AUTH.authorization}\r\n`
            assert.match(await raw(m.port, `${head}Content-Length: 1\r\nContent-Length: 2\r\n\r\nab`), /^HTTP\/1\.1 400/)
            assert.match(await raw(m.port, `${head}Content-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`), /^HTTP\/1\.1 400/)
            assert.equal(n, 0)
        })

        it('Expect: 100-continue without a token gets 401', async function() {
            let n = 0
            let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: 'login', handler: () => ++n } })
            assert.match(await raw(m.port, 'POST /a HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n'), /^HTTP\/1\.1 401/)
            assert.match(await raw(m.port, `POST /a HTTP/1.1\r\nHost: a\r\nAuthorization: ${AUTH.authorization}\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n`), /^HTTP\/1\.1 100/)
            assert.equal(n, 0)
        })

    })

    describe('HTTP/2', function() {

        it('stream routes, refusal before the body, and the limit of the body', async function() {
            let n = 0
            let m = await kit.start({
                before: ruler,
                opt: { funLog },
                serverOpt: genH2(),
                defs: [
                    {
                        method: 'POST',
                        path: '/s',
                        gate: 'login',
                        options: { payload: { output: 'stream', maxBytes: 100 } },
                        handler: async (q) => {
                            for await (let c of q.payload) {
                                n += c.length
                            }
                            return `got ${n}`
                        },
                    },
                    { method: 'POST', path: '/a', gate: 'login', options: { payload: { maxBytes: 100, timeout: 100 } }, handler: (q) => String(q.payload) },
                    { method: 'POST', path: '/b', gate: 'login', options: { payload: { maxBytes: 100 } }, handler: (q) => String(q.payload) },
                ],
            })
            let ask = async (path, headers, body) => {
                let r = await call2(m.port, 'POST', path, { headers, body })
                assert.deepEqual([r.rst, r.cut, r.isHang], [0, undefined, undefined])
                return brief(r)
            }
            assert.equal(await ask('/s', {}, 'abc'), F401)
            assert.equal(await ask('/s', AUTH, 'x'.repeat(5000)), F411)
            assert.equal(await ask('/s', { ...AUTH, 'content-length': '5' }, 'hello'), '200 got 5')
            assert.equal(await ask('/b', { ...AUTH, 'content-type': 'text/plain', 'content-length': '5' }, 'hello'), '200 hello')
            assert.equal(n, 5)
        })

        it('the limit of the body closes the stream of a client that does not end, with one record for each request', async function() {
            let payloads = {
                '/a': { maxBytes: 100, timeout: TIMEOUT },
                '/o': { maxBytes: 10, timeout: false },
                '/s': { output: 'stream', timeout: TIMEOUT, allow: 'application/json' },
                '/f': { output: 'file', uploads, timeout: TIMEOUT },
            }
            let m = await kit.start({
                before: ruler,
                opt: { funLog, allowedOrigins: '*' },
                serverOpt: genH2(),
                defs: Object.entries(payloads).map(([path, payload]) => ({ method: 'POST', path, gate: 'login', options: { payload }, handler: ok })),
            })
            let done = m.results
            for (let [method, path, reply, kind, status, limit, rst] of [
                ['POST', '/a', F408, 'bodyTimeout', 408, ROUTE_LIMIT, 0], //與HTTP/1.1同一時限, 但收到原本之失敗而不是連線中斷
                ['POST', '/o', F413, 'bodyTooLarge', 413, LIMITS.discard, 0],
                ['POST', '/s', F415, 'badMediaType', 415, ROUTE_LIMIT, 0],
                ['POST', '/nope', F404, 'notFound', 404, LIMITS.special, 0],
                ['POST', '/f', 'NONE', 'bodyTimeout', 499, ROUTE_LIMIT, 8], //hapi寫檔時沒有時限, 停止接收亦不會使其失敗, 故直接關閉串流
            ]) {
                reset()
                done.length = 0
                let r = await call2(m.port, method, path, { headers: { ...bin, 'content-length': '50' }, body: 'abc', stay: true })
                await until(() => done.length > 0 && logs.length > 0, 'the records')
                await sleep(50)
                assert.deepEqual([brief(r), r.rst, r.isHang], [reply, rst, undefined], path)
                assert.deepEqual([done.map((v) => [v.kind, v.status]), logs.map((v) => [v.kind, v.status]), at], [[[kind, status]], [[kind, status]], [limit]], path)
            }
            reset()
            done.length = 0
            let r = await call2(m.port, 'OPTIONS', '/a', { headers: { 'origin': 'https://a.b', 'access-control-request-method': 'POST', 'content-length': '50' }, body: 'abc', stay: true })
            await until(() => done.length > 0, 'the record')
            assert.deepEqual([r.status, r.rst, r.isHang, done, logs], [200, 0, undefined, [{ gate: null, kind: '', status: 200 }], []])
        })

        it('a failure closes the stream of a client that neither ends nor gives content-length, with one record for each request', async function() {
            //沒有content-length者, hapi不等本體收完即回覆; 請求端不結束時, 串流須由關卡於回覆送完後關閉
            //wide, 結果不是408者之payload.timeout, 與本體時限之寬限: 須遠大於負載高時事件迴圈之停頓
            //前者太短則先到期而得408(解壓於另一執行緒進行, 其錯誤須等下一輪才得知), 後者太短則於408送完前即中斷串流
            let wide = 5000
            let rows = {
                '/408': [{ payload: { timeout: TIMEOUT } }, 'abc', 408, 'bodyTimeout'],
                '/413': [{ payload: { timeout: wide, maxBytes: 10 } }, 'x'.repeat(50), 413, 'bodyTooLarge'],
                '/413-false': [{ payload: { timeout: false, maxBytes: 10 } }, 'x'.repeat(50), 413, 'bodyTooLarge'],
                '/400': [{ payload: { timeout: wide } }, 'not gzip', 400, 'badRequest', { 'content-encoding': 'gzip' }],
                '/503': [{ timeout: { server: 50 }, payload: { timeout: wide } }, 'abc', 503, 'unavailable'],
                '/404': [null, 'abc', 404, 'notFound'],
            }
            let done = []
            let m = await kit.start({
                limits: { ...LIMITS, grace: wide },
                opt: { funLog },
                serverOpt: genH2(),
                before: (server, gate) => server.events.on('response', (q) => done.push([q.path, gate.resultOf(q)])),
                defs: Object.entries(rows).filter(([, [options]]) => options !== null).map(([path, [options]]) => ({ method: 'POST', path, gate: 'login', options, handler: ok })),
            })
            let n = 0
            for (let [path, [, body, status, kind, headers]] of Object.entries(rows)) {
                let r = await call2(m.port, 'POST', path, { headers: { ...bin, ...headers }, body, stay: true })
                assert.deepEqual([r.status, JSON.parse(r.body).code, r.rst, r.cut, r.isHang], [status, kind, 0, undefined, undefined], path)
                n++
                await until(() => done.length >= n && logs.length >= n, path)
            }
            await sleep(2 * wide + 50) //各列之時限到期後亦無第二筆
            assert.deepEqual(done, Object.entries(rows).map(([path, [options, , status, kind]]) => [path, { gate: options === null ? null : 'login', kind, status }]))
            assert.deepEqual(logs.map((v) => [v.route, v.kind, v.status]), Object.entries(rows).map(([path, [options, , status, kind]]) => [options === null ? '(no route)' : `POST ${path}`, kind, status]))
        })

        it('a failure larger than the window of the stream is sent whole before the stream is closed', async function() {
            let text = 'x'.repeat(300000)
            let m = await kit.start({ opt: { toReply: ({ kind }) => ({ kind, text }) }, serverOpt: genH2(), defs: { method: 'POST', path: '/a', gate: 'login', options: { payload: { maxBytes: 10 } }, handler: ok } })
            for (let [headers, kind] of [[{}, 'unauthorized'], [bin, 'bodyTooLarge']]) {
                let r = await call2(m.port, 'POST', '/a', { headers, body: 'x'.repeat(50), stay: true })
                assert.deepEqual([JSON.parse(r.body), r.rst, r.cut], [{ kind, text }, 0, undefined])
            }
        })

        it('the limit of the body reached while a failure is being sent closes the stream, and the failure is not reported as something else', async function() {
            //請求端不讀回覆: 503大於串流之視窗而送不完, 其後本體時限到期
            let text = 'x'.repeat(300000)
            let defs = { method: 'POST', path: '/a', gate: 'login', options: { timeout: { server: 50 }, payload: { timeout: TIMEOUT } }, handler: ok }
            let m = await kit.start({ opt: { funLog, toReply: ({ kind }) => ({ kind, text }) }, serverOpt: genH2(), defs })
            let client = http2.connect(`http://127.0.0.1:${m.port}`)
            let req = client.request({ ':method': 'POST', ':path': '/a', ...bin })
            req.on('error', () => {})
            try {
                req.write('abc')
                await until(() => req.closed && m.results.length > 0, 'the end of the stream')
            }
            finally {
                client.destroy()
            }
            assert.equal(req.rstCode, 8)
            assert.deepEqual(m.results.map((v) => v.kind), ['unavailable'])
            assert.deepEqual(logs, [{ kind: 'unavailable', reason: 'timeout.server reached', reasonCode: 'serverTimeout', status: 503, route: 'POST /a', errType: 'Error' }])
        })

        it('a body that is refused while the client sends it whole: the reply ends normally, with one response event and one record', async function() {
            let m = await kit.start({ opt: { funLog }, serverOpt: genH2(), defs: { method: 'POST', path: '/a', gate: 'login', options: { payload: { maxBytes: 1000, multipart: true } }, handler: ok } })
            let part = '--B\r\nContent-Disposition: form-data; name="a"\r\n\r\n'
            let over = [F413, 'bodyTooLarge', 413]
            for (let [name, [reply, kind, status], body, type, tail] of [
                ['small', over, 'x'.repeat(5000), BIN_TYPE['content-type'], null],
                ['larger than the window of the stream', over, 'x'.repeat(300000), BIN_TYPE['content-type'], null],
                ['in two parts', over, 'x'.repeat(50000), BIN_TYPE['content-type'], { ms: 50, body: 'x'.repeat(50000) }],
                ['multipart', [F400, 'badRequest', 400], part + 'x'.repeat(300000), 'multipart/form-data; boundary=B', null],
            ]) {
                reset()
                m.results.length = 0
                let r = { status: 0, body: '' }
                let client = http2.connect(`http://127.0.0.1:${m.port}`)
                try {
                    let req = client.request({ ':method': 'POST', ':path': '/a', ...AUTH, 'content-type': type })
                    req.setEncoding('utf8')
                    req.on('response', (h) => {
                        r.status = h[':status']
                    })
                    req.on('data', (d) => {
                        r.body += d
                    })
                    req.on('error', (err) => {
                        r.cut = err.code
                    })
                    if (tail === null) {
                        req.end(body)
                    }
                    else {
                        req.write(body)
                        setTimeout(() => req.end(tail.body), tail.ms)
                    }
                    await until(() => req.closed && m.results.length > 0, `the end of the stream and the response event, ${name}`)
                    assert.equal(client.closed || client.destroyed, false, 'the connection is still there')
                    r.rst = req.rstCode
                }
                finally {
                    client.destroy()
                }
                assert.deepEqual([brief(r), r.rst, r.cut, m.results, logs.map((v) => [v.kind, v.status])], [reply, 0, undefined, [{ gate: 'login', kind, status }], [[kind, status]]], name)
            }
        })

        describe('options.timeout.server is reached while the handler of a stream route has not read the whole body', function() {
            //mounts, 掛入方式: 回傳{ port, results }
            let two = async (def) => {
                let results = []
                let other = genGate({ token: TOKEN, funLog }, LIMITS)
                let m = await kit.start({
                    serverOpt: genH2(),
                    before: (server) => {
                        server.events.on('response', (q) => results.push(other.resultOf(q)))
                        other.attach(server, { external: true })
                        other.route(def)
                    },
                    attach: { selfGuarded: [{ method: 'POST', path: '/s' }] },
                    defs: { method: 'GET', path: '/b', gate: 'login', handler: ok },
                })
                return { port: m.port, results }
            }
            let one = (attach) => (defs) => kit.start({ attach, opt: { funLog }, serverOpt: genH2(), defs })
            let mounts = { 'self': one(undefined), 'external': one({ external: true }), 'self, the route belongs to another gate': two }
            //ways, 處理函數之作法, 回傳所讀到之位元組數; gone完成後才開始讀, 或讀一部分後等它完成
            let late = (read) => async (s, gone) => {
                await gone
                return read(s)
            }
            let counter = () => {
                let out = new Writable({
                    write(c, enc, cb) {
                        out.n += c.length
                        cb()
                    },
                })
                out.n = 0
                return out
            }
            let ways = {
                'by for await': late(async (s) => {
                    let n = 0
                    for await (let c of s) {
                        n += c.length
                    }
                    return n
                }),
                'by stream/consumers': late(async (s) => (await buffer(s)).length),
                'by pipeline': late(async (s) => {
                    let out = counter()
                    await pipeline(s, out)
                    return out.n
                }),
                'by pipe': late((s) => new Promise((resolve, reject) => {
                    let out = counter()
                    s.on('error', reject)
                    s.pipe(out).on('finish', () => resolve(out.n))
                })),
                'not at all': late(async () => 0),
                'a part of it, before the reply is sent': async (s, gone) => {
                    await new Promise((resolve) => s.once('readable', resolve))
                    let n = s.read(5).length
                    await gone
                    return n
                },
            }
            let own = { 'not at all': 0, 'a part of it, before the reply is sent': 5 } //不讀完者所得之位元組數

            it('the same handlers get the whole body when the limit is not reached', async function() {
                for (let [way, read] of Object.entries(ways).filter(([way]) => !(way in own))) {
                    for (let size of [20, 200000]) {
                        reset()
                        let handler = async (q) => `got ${await read(q.payload, Promise.resolve())}`
                        let m = await kit.start({ opt: { funLog }, serverOpt: genH2(), defs: { method: 'POST', path: '/s', gate: 'login', options: { payload: { output: 'stream' }, timeout: { server: 5000 } }, handler } })
                        let r = await call2(m.port, 'POST', '/s', { headers: { ...bin, 'content-length': String(size) }, body: 'x'.repeat(size) })
                        assert.deepEqual([brief(r), r.rst, r.cut, r.isHang, logs], [`200 got ${size}`, 0, undefined, undefined, []], `${way}, ${size}`)
                    }
                }
            })

            for (let [mount, start] of Object.entries(mounts)) {
                it(`${mount}: a handler that reads it after the reply is sent gets the end of it and no error, and the request ends when the handler ends`, async function() {
                    for (let [way, read] of Object.entries(ways)) {
                        for (let size of [20, 200000]) { //後者大於串流之視窗
                            reset()
                            let tag = `${way}, ${size}`
                            let go = null
                            let gone = new Promise((resolve) => {
                                go = resolve
                            })
                            let seen = []
                            let stream = null
                            let handler = async (q) => {
                                stream = q.raw.res.stream
                                await read(q.payload, gone).then((n) => seen.push(n), (err) => seen.push(err.code || err.message))
                                return 'late'
                            }
                            let m = await start({ method: 'POST', path: '/s', gate: 'login', options: { payload: { output: 'stream' }, timeout: { server: 100 } }, handler })
                            let client = http2.connect(`http://127.0.0.1:${m.port}`) //連線須維持到最後: 連線關閉者, 伺服器端之串流隨之關閉
                            try {
                                let req = client.request({ ':method': 'POST', ':path': '/s', ...bin, 'content-length': String(size) })
                                let status = 0
                                req.on('response', (h) => {
                                    status = h[':status']
                                })
                                req.on('error', () => {}) //其餘本體不再接收
                                req.resume()
                                req.end('x'.repeat(size))
                                await until(() => req.closed, `the end of the reply, ${tag}`)
                                await sleep(20)
                                assert.deepEqual([status, req.rstCode, seen], [503, 0, []], tag)
                                if (way.startsWith('a part') && size > 20) { //尚有內容未讀, 處理函數結束前可能再讀, 故串流不關閉
                                    assert.deepEqual([m.results, stream.destroyed], [[], false], tag)
                                }
                                go()
                                await until(() => m.results.length > 0 && stream.destroyed, `the end of the request, ${tag}`)
                                await sleep(20)
                                assert.equal(client.closed || client.destroyed, false, 'the connection is still there')
                            }
                            finally {
                                go()
                                client.destroy()
                            }
                            assert.deepEqual([seen, m.results], [[own[way] ?? 0], [{ gate: 'login', kind: 'unavailable', status: 503 }]], tag)
                            assert.deepEqual(logs.filter((v) => v.kind !== undefined).map((v) => [v.kind, v.reason]), [['unavailable', 'timeout.server reached']], tag)
                        }
                    }
                })
            }
        })

        it('a handler that has ended while its own listeners still read the body: the body is ended, not broken', async function() {
            //讀取者可以data或readable事件讀取
            for (let name of ['data', 'readable']) {
                let seen = []
                let handler = (q) => {
                    let s = q.payload
                    s.on(name, () => s.read())
                    for (let k of ['end', 'aborted', 'error', 'close']) {
                        s.on(k, () => seen.push(k))
                    }
                    throw new Error('x')
                }
                let m = await kit.start({ serverOpt: genH2(), defs: { method: 'POST', path: '/s', gate: 'login', options: { payload: { output: 'stream' } }, handler } })
                let r = await call2(m.port, 'POST', '/s', { headers: { ...bin, 'content-length': '50' }, body: 'abc', stay: true })
                await until(() => m.results.length > 0 && seen.includes('close'), 'the end of the request')
                assert.deepEqual([r.status, r.rst, seen], [500, 0, ['end', 'close']], name)
            }
        })

        it('a stream request without a body on HTTP/2', async function() {
            let m = await kit.start({
                serverOpt: genH2(),
                defs: { method: 'POST', path: '/s', gate: 'login', options: { payload: { output: 'stream' } }, handler: ok },
            })
            assert.equal((await call2(m.port, 'POST', '/s', { headers: AUTH })).status, 200)
        })

    })

    it('server.inject does not leave a timer running', async function() {
        //inject之回覆沒有連線, 計時器仍須清除, 否則行程會多留一個時限(正式值為10秒)
        let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: 'login', handler: ok }, noStart: true })
        await m.server.initialize()
        let count = () => process.getActiveResourcesInfo().filter((v) => v === 'Timeout').length
        let n = count()
        assert.equal((await m.server.inject('/nope')).statusCode, 404)
        assert.equal((await m.server.inject({ method: 'POST', url: '/a', payload: '{}' })).statusCode, 401)
        assert.equal((await m.server.inject({ method: 'POST', url: '/a', payload: '{}', headers: AUTH })).statusCode, 200)
        assert.equal(count(), n)
    })

})
