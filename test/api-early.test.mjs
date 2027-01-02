import assert from 'assert/strict'
import fs from 'fs'
import http2 from 'http2'
import net from 'net'
import { fileURLToPath } from 'url'
import { PassThrough, Readable } from 'stream'
import v8 from 'v8'
import vm from 'vm'
import zlib from 'zlib'
import Boom from '@hapi/boom'
import genGate from '../src/_genGate.mjs'
import keepReply from '../src/_keepReply.mjs'
import { AUTH, F500_REPLY, JSON_TYPE, LIMITS, TOKEN, brief, call, call2, fail, genH2, rawCall, sleep, until, useKit } from './tools/gateKit.mjs'


//規則R17與R18: 請求本體之後還有不合語法之內容者, 回400而服務照常; 已交出之回覆不再更換


let F400 = fail(400, 'bad request', 'badRequest')
let F503 = fail(503, 'service unavailable', 'unavailable')
let modes = { 'self': undefined, 'external': { external: true } }
let BAD = ['badRequest', 'thrown', 400]
let LATE = 'thrown after the request is over'
let TIME_UP = ['unavailable', 'timeout.server reached', 503]


//WAIT, options.timeout.server; 到期時使用端函數須已開始執行, 故須大於負載高時事件迴圈之停頓
let WAIT = 300


//genSignal, 由測試觸發之promise: 等待者為on, 觸發為fire
let genSignal = () => {
    let fire = null
    let on = new Promise((resolve) => {
        fire = resolve
    })
    return { on, fire }
}


//turns, 等候數輪事件迴圈, 使已觸發者之後續皆執行完
let turns = async () => {
    for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve))
    }
}


//missing, 不存在之檔案之讀取串流
let missing = () => fs.createReadStream(fileURLToPath(new URL('./_tmp/not-there', import.meta.url)))


//post, 送出POST /a; tail接在本體之後而於同一次送出, more為promise, 完成時送出其值
let post = (port, { type = JSON_TYPE['content-type'], headers = [], body = '{}', length = Buffer.byteLength(body, 'latin1'), tail = '', more = null } = {}) => {
    return rawCall(port, ['POST /a HTTP/1.1', 'Host: h.test', `Authorization: Bearer ${TOKEN}`, `Content-Type: ${type}`, `Content-Length: ${length}`, ...headers], body + tail, more)
}


describe('api-early', function() {
    let kit = useKit()
    let logs = []
    let funLog = (label, { kind, reason, status }) => {
        if (kind !== undefined) { //掛入時之警告沒有種類
            logs.push([kind, reason, status])
        }
    }

    beforeEach(() => {
        logs.length = 0
    })

    //open, 只有POST /a一條路由之伺服器
    let open = (cfg, handler, options, gate = 'login') => kit.start({ ...cfg, opt: { funLog, ...cfg.opt }, defs: { method: 'POST', path: '/a', gate, options, handler } })

    //isServed, 其後之正常請求照常
    let isServed = async (m) => {
        logs.length = 0
        let r = await m.call('POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' })
        assert.deepEqual([r.status, logs], [200, []], 'the next request')
    }

    describe('content that is not legal after the body', function() {
        let gzip = ['Content-Encoding: gzip']
        let bodies = {
            'JSON': { body: '{"a":1}' },
            'JSON that is broken': { body: '{"a' },
            'JSON with __proto__': { body: '{"__proto__":1}' },
            'a type that is not supported': { type: 'application/xml' },
            'a type that is not legal': { type: 'zz' },
            'multipart that is broken': { type: 'multipart/form-data; boundary=B', body: 'x' },
            'multipart without a boundary': { type: 'multipart/form-data', body: 'x' },
            'gzip that is broken': { headers: gzip },
        }
        let tails = ['zz', 'GET / HTTP/9.9\r\n\r\n', 'GET /a HTTP/1.1\r\nHost: h.test\r\n\r\n']

        //keepLong, 閒置之連線保留60秒, 使期限內之關閉只能來自回覆
        let keepLong = (server) => {
            server.listener.keepAliveTimeout = 60000
        }

        for (let [mode, attach] of Object.entries(modes)) {
            for (let [name, req] of Object.entries(bodies)) {
                it(`${mode}, ${name}: 400 with one record, and the next request is served`, async function() {
                    let m = await open({ attach }, () => 'x', { payload: { multipart: true } })
                    for (let tail of tails) {
                        logs.length = 0
                        m.results.length = 0
                        let r = await post(m.port, { ...req, tail })
                        await until(() => m.results.length > 0, 'the result')
                        await turns()
                        assert.deepEqual([brief(r), m.results, logs], [F400, [{ gate: 'login', kind: 'badRequest', status: 400 }], [BAD]], tail)
                    }
                    await isServed(m)
                })
            }

            it(`${mode}, a compressed body that is still being read: 400 with one record`, async function() {
                let body = zlib.gzipSync(JSON.stringify({ a: 'x'.repeat(300000) })).toString('latin1')
                let m = await open({ attach }, () => 'x')
                let r = await post(m.port, { headers: gzip, body, tail: 'zz' })
                await turns()
                assert.deepEqual([brief(r), m.results.length, logs], [F400, 1, [BAD]])
                await isServed(m)
            })

            it(`${mode}, while opt.verify runs: 400 with one record, whatever its result is`, async function() {
                for (let ok of [true, false]) {
                    logs.length = 0
                    let begin = genSignal()
                    let end = genSignal()
                    let verify = async () => {
                        begin.fire('zz')
                        await end.on
                        return ok
                    }
                    let n = 0
                    let m = await open({ attach, opt: { verify } }, () => ++n)
                    let r = await post(m.port, { more: begin.on })
                    end.fire()
                    await turns()
                    assert.deepEqual([brief(r), m.results, logs, n], [F400, [{ gate: 'login', kind: 'badRequest', status: 400 }], [BAD], 0], String(ok))
                }
            })
        }

        for (let [mode, attach] of Object.entries(modes)) {
            for (let method of ['POST', 'GET']) {
                it(`${mode}, ${method} on a connection that is kept: the reply tells that the connection is closed, and the server closes it`, async function() {
                    let begin = genSignal()
                    let end = genSignal()
                    let handler = () => {
                        begin.fire(tails[1])
                        return end.on
                    }
                    let m = await kit.start({ before: keepLong, attach, opt: { funLog }, defs: { method, path: '/a', gate: 'login', handler } })
                    let lines = [`${method} /a HTTP/1.1`, 'Host: h.test', 'Connection: keep-alive', `Authorization: Bearer ${TOKEN}`]
                    let r = method === 'GET' ? await rawCall(m.port, lines, '', begin.on) : await rawCall(m.port, [...lines, 'Content-Type: application/json', 'Content-Length: 2'], '{}', begin.on)
                    end.fire()
                    await turns()
                    assert.deepEqual([brief(r), r.headers.connection, logs], [F400, 'close', [BAD]])
                })
            }
        }

        it('self, a connection that is kept and a source that is not allowed: the same', async function() {
            let m = await kit.start({ before: keepLong, opt: { funLog }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })
            let r = await rawCall(m.port, ['GET /a HTTP/1.1', 'Host: h.test', 'Connection: keep-alive', 'Origin: https://a.b'], tails[1])
            await turns()
            assert.deepEqual([brief(r), r.headers.connection, logs], [fail(403, 'forbidden origin', 'badOrigin'), 'close', [['badOrigin', 'not in the allow list', 403]]])
        })

        it('self, while an own onRequest runs: 400 with one record, also when the source is not allowed', async function() {
            let begin = genSignal()
            let end = genSignal()
            let before = (server) => server.ext('onRequest', async (req, h) => {
                begin.fire('zz')
                await end.on
                return h.continue
            })
            let m = await open({ before }, () => 'x')
            let r = await post(m.port, { headers: ['Origin: https://a.b'], more: begin.on })
            end.fire()
            await turns()
            assert.deepEqual([brief(r), m.results.map((v) => v.kind), logs], [F400, ['badRequest'], [BAD]])
        })
    })

    describe('an own asynchronous onPreAuth registered before attach is still running when the reply is given', function() {
        let handler = () => 'x'
        let chunked = ['Content-Type: application/json', 'Transfer-Encoding: chunked']
        for (let [name, { attach, opt, path = '/a', gate, headers = ['Content-Type: application/json', 'Content-Length: 2'], options, late = false }] of Object.entries({
            'external, the source is not allowed': { attach: { external: true }, opt: { allowedOrigins: [] }, headers: ['Origin: https://a.b', 'Content-Length: 2'] },
            'self, a route that is not declared': { path: '/b', late: true },
            'self, a public stream route without content-length': { gate: 'public', headers: chunked, options: { payload: { output: 'stream' } } },
        })) {
            it(`${name}: 400 with one record`, async function() {
                let begin = genSignal()
                let end = genSignal()
                let before = (server) => server.ext('onPreAuth', async (req, h) => {
                    begin.fire('zz\r\n')
                    await end.on
                    return h.continue
                })
                let m = await open({ attach, opt, before }, handler, options, gate)
                if (late) {
                    m.server.route({ method: 'POST', path, handler })
                }
                let r = await rawCall(m.port, [`POST ${path} HTTP/1.1`, 'Host: h.test', `Authorization: Bearer ${TOKEN}`, ...headers], headers === chunked ? '' : '{}', begin.on)
                end.fire()
                await turns()
                assert.deepEqual([brief(r), m.results.map(({ kind, status }) => [kind, status]), logs], [F400, [['badRequest', 400]], [BAD]])
                await isServed(m)
            })
        }
    })

    describe('content that is not legal is found before the route is known', function() {
        //沒有本體而其後隨即有不合語法之內容者, 回覆於比對路由之前即交出
        let send = (port, headers) => post(port, { body: '', tail: 'zz', headers })
        let steps = []
        let verify = () => {
            steps.push('verify')
            return true
        }
        let handler = () => {
            steps.push('handler')
            return 'x'
        }

        beforeEach(() => {
            steps.length = 0
        })

        let ownPre = (server) => server.ext('onPreResponse', async (req, h) => {
            await turns()
            return h.continue
        })
        let ownBoth = (server) => {
            ownPre(server)
            server.ext('onRequest', async (req, h) => h.continue)
        }
        let bad = ['Origin: https://a.b']
        let F403 = fail(403, 'forbidden origin', 'badOrigin')
        let BAD_ORIGIN = ['badOrigin', 'not in the allow list', 403]
        for (let [name, { headers, isSelf = false, own = () => {}, reply = F400, record = BAD }] of Object.entries({
            'a route of the gate': {},
            'a route of the gate, an own asynchronous onPreResponse is registered before attach': { own: ownPre },
            'a route listed in selfGuarded, an own asynchronous onPreResponse is registered before attach': { own: ownPre, isSelf: true },
            'the source is not allowed': { headers: bad, reply: F403, record: BAD_ORIGIN },
            'the source is not allowed, an own asynchronous onPreResponse is registered before attach': { own: ownPre, headers: bad, reply: F403, record: BAD_ORIGIN },
            'the source is not allowed, an own onRequest is also registered before attach': { own: ownBoth, headers: bad },
        })) {
            it(`self, ${name}: ${reply.slice(0, 3)} with one record`, async function() {
                let def = { method: 'POST', path: '/a', handler }
                let m = await kit.start({
                    before: (server) => {
                        own(server)
                        if (isSelf) {
                            server.route(def)
                        }
                    },
                    attach: { selfGuarded: isSelf ? [{ method: 'POST', path: '/a' }] : [] },
                    opt: { funLog, verify },
                    defs: isSelf ? [] : { ...def, gate: 'login' },
                })
                let r = await send(m.port, headers)
                await turns()
                assert.deepEqual([brief(r), m.results.map(({ kind, status }) => [kind, status]), logs, steps], [reply, [[record[0], record[2]]], [record], []])
                await isServed(m)
            })
        }

        it('external: the reply of the server itself, and the route is not run', async function() {
            let m = await open({ attach: { external: true }, opt: { verify } }, handler)
            let r = await send(m.port)
            await turns()
            assert.deepEqual([r.status, JSON.parse(r.body).message, logs, steps], [400, 'Bad Request', [], []])
            await isServed(m)
        })
    })

    describe('a step that ends while the reply is being sent', function() {
        //以cookie之autoValue使回覆停在送出之階段, 處理步驟於此時結束
        let hold = (act) => (server) => server.state('c', {
            isSecure: false,
            autoValue: async (req) => {
                await act(req)
                await turns()
                return 'v'
            },
        })
        let toss = (err) => () => {
            throw err
        }
        let ends = {
            'a value': [() => 'late', []],
            'an error': [toss(new RangeError('x')), [['handlerError', LATE, 500]]],
            'a Boom of 404': [toss(Boom.notFound('x')), [['notFound', LATE, 404]]],
            'a stream': [() => {
                let s = new PassThrough()
                s.write('late')
                return s
            }, []],
        }
        let earlies = {
            'content that is not legal': [F400, BAD, undefined],
            'options.timeout.server': [F503, TIME_UP, { timeout: { server: WAIT } }],
        }

        for (let [mode, attach] of Object.entries(modes)) {
            for (let [early, [reply, record, options]] of Object.entries(earlies)) {
                for (let [name, [end, lates]] of Object.entries(ends)) {
                    it(`${mode}, ${early}, the handler ends with ${name}: the reply is not changed`, async function() {
                        let begin = genSignal()
                        let go = genSignal()
                        let got = null
                        let handler = async () => {
                            begin.fire('zz')
                            await go.on
                            got = end()
                            return got
                        }
                        let m = await open({ attach, before: hold(go.fire) }, handler, options)
                        let r = await post(m.port, { more: options === undefined ? begin.on : null })
                        await turns()
                        let [kind, , status] = record
                        assert.deepEqual([brief(r), r.headers['set-cookie'].split(';')[0]], [reply, 'c=v'])
                        assert.deepEqual([m.results, logs], [[{ gate: 'login', kind, status }], [record, ...lates]])
                        if (name === 'a stream') { //依案例而不依所得之值, 否則處理函數沒有執行時不會斷言
                            assert.equal(got.destroyed, true, 'the stream is closed')
                        }
                    })
                }
            }

            it(`${mode}, opt.verify refuses while the reply is being sent: the reply is not changed`, async function() {
                for (let [early, [reply, record, options]] of Object.entries(earlies)) {
                    logs.length = 0
                    let begin = genSignal()
                    let go = genSignal()
                    let verify = async () => {
                        begin.fire('zz')
                        await go.on
                        return false
                    }
                    let m = await open({ attach, before: hold(go.fire), opt: { verify } }, () => 'x', options)
                    let r = await post(m.port, { more: options === undefined ? begin.on : null })
                    await turns()
                    let [kind, , status] = record
                    assert.deepEqual([brief(r), m.results, logs], [reply, [{ gate: 'login', kind, status }], [record]], early)
                }
            })

            it(`${mode}, options.timeout.server, the rest of the body is received and is not legal: the reply is not changed`, async function() {
                let rest = genSignal()
                let act = async (req) => {
                    rest.fire('a')
                    await until(() => req.payload === null, 'the end of the body') //hapi解析失敗後設為null
                }
                let m = await open({ attach, before: hold(act) }, () => 'x', { timeout: { server: WAIT } })
                let r = await post(m.port, { body: '{"', length: 3, more: rest.on })
                await turns()
                assert.deepEqual([brief(r), m.results, logs], [F503, [{ gate: 'login', kind: 'unavailable', status: 503 }], [TIME_UP]])
            })
        }

        it('self, the route belongs to another gate and is listed in selfGuarded: the reply is not changed', async function() {
            for (let [name, [end, lates]] of Object.entries(ends)) {
                logs.length = 0
                let go = genSignal()
                let other = genGate({ token: TOKEN, funLog }, LIMITS)
                let handler = async () => {
                    await go.on
                    return end()
                }
                let before = (server) => {
                    hold(go.fire)(server)
                    other.attach(server, { external: true })
                    other.route({ method: 'POST', path: '/a', gate: 'login', options: { timeout: { server: WAIT } }, handler })
                }
                let m = await kit.start({ before, attach: { selfGuarded: [{ method: 'POST', path: '/a' }] }, defs: { method: 'GET', path: '/b', gate: 'login', handler: () => 'x' } })
                let r = await post(m.port)
                await turns()
                assert.deepEqual([brief(r), logs], [F503, [TIME_UP, ...lates]], name)
            }
        })

        it('self, a route listed in selfGuarded that is not registered by any gate: the reply is the one of the server itself, and it is not changed', async function() {
            let gaps = {
                'an asynchronous cookie': (go) => hold(go.fire),
                'an own asynchronous onPreResponse': (go) => (server) => server.ext('onPreResponse', async (req, h) => {
                    go.fire()
                    await turns()
                    return h.continue
                }),
            }
            for (let [gap, build] of Object.entries(gaps)) {
                for (let [name, end] of [...Object.entries(ends).map(([k, [v]]) => [k, v]), ['a stream that fails', missing]]) {
                    logs.length = 0
                    let go = genSignal()
                    let got = null
                    let handler = async () => {
                        await go.on
                        got = end()
                        return got
                    }
                    let before = (server) => {
                        build(go)(server)
                        server.route({ method: 'POST', path: '/a', options: { timeout: { server: WAIT } }, handler })
                    }
                    let m = await kit.start({ before, attach: { selfGuarded: [{ method: 'POST', path: '/a' }] }, opt: { funLog }, defs: { method: 'GET', path: '/b', gate: 'login', handler: () => 'x' } })
                    let r = await post(m.port)
                    await turns()
                    assert.deepEqual([r.status, JSON.parse(r.body).message, m.results, logs], [503, 'Service Unavailable', [{ gate: 'selfGuarded', kind: '', status: 503 }], []], `${gap}, ${name}`)
                    if (name.startsWith('a stream')) {
                        await until(() => got.destroyed, `the end of the stream, ${gap}, ${name}`)
                    }
                }
            }
        })

        for (let [mode, attach] of Object.entries(modes)) {
            it(`${mode}, a value of the handler that hapi has to close is closed once`, async function() {
                //如@hapi/inert之檔案: 內容不是串流而另有須釋放者, 以回覆之close交給hapi
                let leave = (port, on) => call(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => on })
                let kinds = {
                    'text': (req, close) => req.generateResponse('late', { variety: 'own', marshal: () => 'late', close }),
                    'a stream': (req, close) => req.generateResponse(new PassThrough(), { variety: 'stream', close }),
                }
                let rows = {
                    'content that is not legal': [undefined, (port, on) => post(port, { more: on }), F400, 'badRequest', 400],
                    'options.timeout.server': [{ timeout: { server: WAIT } }, (port) => post(port), F503, 'unavailable', 503],
                    'the client leaves': [undefined, leave, 'HANG', 'aborted', 499],
                }
                for (let [early, [options, send, reply, kind, status]] of Object.entries(rows)) {
                    for (let [what, isSent] of Object.keys(kinds).flatMap((k) => kind === 'aborted' ? [[k, false]] : [[k, true], [k, false]])) { //處理函數於回覆送完後, 或送出之間結束; 請求端離開者, 請求於處理函數結束後才結束
                        logs.length = 0
                        let begin = genSignal()
                        let seen = []
                        let made = null
                        let handler = async (req) => {
                            begin.fire('zz')
                            await until(() => isSent ? req.info.completed > 0 : req._isReplied === true || req.raw.res.destroyed, 'the reply')
                            made = kinds[what](req, () => seen.push(req.info.completed > 0))
                            return made
                        }
                        //送出之間結束者: 內容為串流時, 回覆等到該串流關閉才送完, 即須當場關閉而不等請求結束
                        let wait = () => what === 'text' ? sleep(50) : until(() => made !== null && made.source.destroyed, 'the end of the stream')
                        let before = hold(() => isSent ? null : wait())
                        let m = await open({ attach, before }, handler, options)
                        let r = await send(m.port, begin.on)
                        let tag = `${early}, ${what}, ${isSent}`
                        await until(() => seen.length > 0 && (what === 'text' || made.source.destroyed), `the close, ${tag}`)
                        await turns()
                        assert.deepEqual([brief(r), m.results, seen, logs.map(([k, , s]) => [k, s])], [reply, [{ gate: 'login', kind, status }], [kind !== 'aborted'], [[kind, status]]], tag) //請求端離開者由hapi自行處置
                    }
                }
            })
        }

        for (let [mode, attach] of Object.entries(modes)) {
            it(`${mode}, an own asynchronous onPreResponse registered before attach is still running: the reply is the same`, async function() {
                for (let [early, [reply, record, options]] of Object.entries(earlies)) {
                    for (let [name, [end, lates]] of Object.entries(ends)) {
                        logs.length = 0
                        let begin = genSignal()
                        let go = genSignal()
                        let before = (server) => server.ext('onPreResponse', async (req, h) => {
                            go.fire()
                            await turns()
                            return h.continue
                        })
                        let handler = async () => {
                            begin.fire('zz')
                            await go.on
                            return end()
                        }
                        let m = await open({ attach, before }, handler, options)
                        let r = await post(m.port, { more: options === undefined ? begin.on : null })
                        await turns()
                        let [kind, , status] = record
                        assert.deepEqual([brief(r), m.results, logs], [reply, [{ gate: 'login', kind, status }], [...lates, record]], `${early}, ${name}`)
                    }
                }
            })

            it(`${mode}, an own asynchronous onPreResponse registered before attach is still running when opt.verify refuses: the reply is the same`, async function() {
                let go = genSignal()
                let before = (server) => server.ext('onPreResponse', async (req, h) => {
                    go.fire(false)
                    await turns()
                    return h.continue
                })
                let m = await open({ attach, before, opt: { verify: () => go.on } }, () => 'x', { timeout: { server: WAIT } })
                let r = await post(m.port)
                await turns()
                assert.deepEqual([brief(r), m.results, logs], [F503, [{ gate: 'login', kind: 'unavailable', status: 503 }], [TIME_UP]])
            })
        }

        for (let [name, [end, lates]] of Object.entries(ends)) {
            it(`HTTP/2, the handler ends with ${name} before the client has read the reply: its result is still 503`, async function() {
                let go = genSignal()
                let text = 'x'.repeat(300000) //大於串流之視窗, 請求端讀取前送不完
                let handler = async () => {
                    await go.on
                    return end()
                }
                let m = await kit.start({
                    opt: { funLog, toReply: ({ kind }) => ({ kind, text }) },
                    serverOpt: genH2(),
                    defs: { method: 'GET', path: '/a', gate: 'login', options: { timeout: { server: WAIT } }, handler },
                })
                let client = http2.connect(`http://127.0.0.1:${m.port}`)
                let body = ''
                try {
                    let req = client.request({ ':path': '/a', ...AUTH })
                    let status = await new Promise((resolve, reject) => {
                        req.on('response', (h) => resolve(h[':status']))
                        req.on('error', reject)
                    })
                    go.fire()
                    await turns()
                    assert.equal(m.results.length, 0, 'the reply is still being sent')
                    req.on('data', (d) => {
                        body += d
                    })
                    await until(() => m.results.length > 0, 'the result')
                    await turns()
                    assert.deepEqual([status, JSON.parse(body)], [503, { kind: 'unavailable', text }])
                }
                finally {
                    client.destroy()
                }
                assert.deepEqual([m.results, logs], [[{ gate: 'login', kind: 'unavailable', status: 503 }], [TIME_UP, ...lates]])
            })
        }

        it('HTTP/2, options.payload.timeout is reached before the client has read the reply: its result is still 503', async function() {
            let m = await kit.start({
                opt: { funLog, toReply: ({ kind }) => ({ kind, text: 'x'.repeat(300000) }) },
                limits: { ...LIMITS, grace: 5000 },
                serverOpt: genH2(),
                defs: { method: 'POST', path: '/a', gate: 'login', options: { timeout: { server: 50 }, payload: { timeout: 100 } }, handler: () => 'x' },
            })
            let client = http2.connect(`http://127.0.0.1:${m.port}`)
            try {
                let req = client.request({ ':method': 'POST', ':path': '/a', ...AUTH, ...JSON_TYPE })
                req.write('{')
                await new Promise((resolve, reject) => {
                    req.on('response', resolve)
                    req.on('error', reject)
                })
                await sleep(200) //payload.timeout於此期間到期
                assert.equal(m.results.length, 0, 'the reply is still being sent')
                req.resume()
                await until(() => m.results.length > 0, 'the result')
            }
            finally {
                client.destroy()
            }
            assert.deepEqual([m.results, logs], [[{ gate: 'login', kind: 'unavailable', status: 503 }], [TIME_UP]])
        })
    })

    describe('functions that throw after the reply is given or the client has left', function() {
        //README〈紀錄〉: 哪些函數所拋出者另記一筆
        let options = (who, act) => ({
            timeout: { server: WAIT },
            validate: who.startsWith('validate.') ? { [who.slice(9)]: act } : {},
            pre: who === 'pre' ? [act] : [],
        })
        let late = { 'verify': [], 'can': [], 'validate.query': ['badRequest', LATE, 400], 'validate.payload': ['badRequest', LATE, 400], 'pre': ['handlerError', LATE, 500], 'handler': ['handlerError', LATE, 500] }
        let leave1 = (port, on) => call(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => on })
        let leave2 = (port, on) => call2(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => on })
        let isRoute = (who) => ['pre', 'handler'].includes(who)
        let rows = {
            'options.timeout.server': [(port) => post(port), undefined, 'unavailable', isRoute],
            'content that is not legal': [(port, on) => post(port, { more: on.then(() => 'zz') }), undefined, 'badRequest', isRoute],
            'the client leaves on HTTP/1.1': [leave1, undefined, 'aborted', (who) => late[who].length > 0],
            'the client leaves on HTTP/2': [leave2, genH2, 'aborted', isRoute],
        }
        for (let [mode, attach] of Object.entries(modes)) {
            for (let [name, [send, serverOpt, kind, isKept]] of Object.entries(rows)) {
                it(`${mode}, ${name}: those of the route are recorded once more, those of the checks are not`, async function() {
                    for (let who of Object.keys(late)) {
                        logs.length = 0
                        let begin = genSignal()
                        let isDone = false
                        let over = null
                        let act = async () => {
                            begin.fire()
                            await until(() => over !== null && over(), 'the end of the request')
                            await turns()
                            isDone = true
                            throw new RangeError('late')
                        }
                        let before = (server) => server.ext('onRequest', (req, h) => {
                            over = () => req.info.completed > 0 || req.raw.res.destroyed || req.raw.req.stream?.destroyed === true
                            return h.continue
                        })
                        let opt = { verify: who === 'verify' ? act : () => true, can: who === 'can' ? act : () => true }
                        let m = await open({ attach, before, opt, serverOpt: serverOpt?.() }, who === 'handler' ? act : () => 'x', options(who, act), { can: 'a' })
                        await send(m.port, begin.on)
                        await until(() => isDone && m.results.length > 0, `the end, ${who}`)
                        await turns()
                        let more = logs.filter(([, reason]) => reason === LATE)
                        assert.deepEqual([m.results.map((v) => v.kind), more], [[kind], isKept(who) ? [late[who]] : []], who)
                        assert.equal(logs.length, 1 + more.length, who)
                    }
                })
            }
        }
    })

    describe('streams given by the steps', function() {
        //lateOf, 使用端函數: 回覆已交出或請求端已離開後, 才得到串流
        let lateOf = (begin, made, make = missing) => async (req) => {
            begin.fire('zz\r\n')
            await until(() => req._isReplied === true || req.raw.res.destroyed, 'the end of the reply or the connection')
            await turns()
            made.push(make())
            return made[0]
        }
        let takeover = (give) => async (req, h) => h.response(await give(req)).takeover()
        let byRoute = (point) => (give) => ({ options: { ext: { [point]: { method: takeover(give) } } } })
        let byServer = (when, point) => (give) => ({ cfg: { [when]: (server) => server.ext(point, takeover(give)) } })
        let places = {
            'the handler': (give) => ({ handler: give }),
            'the handler, by h.response': (give) => ({ handler: async (req, h) => h.response(await give(req)) }),
            'a pre of the route, by takeover': (give) => ({ options: { pre: [takeover(give)] } }),
            'a pre of the route, returned by the handler later': (give) => ({ options: { pre: [{ method: give, assign: 's' }] }, handler: (req) => until(() => req.pre.s.closed, 'the end of the stream').then(() => req.pre.s) }),
            'an onPreHandler of the route': byRoute('onPreHandler'),
            'an onPostHandler of the route': byRoute('onPostHandler'),
            ...Object.fromEntries(['before', 'after'].flatMap((when) => ['onPreAuth', 'onPostAuth', 'onPreHandler', 'onPostHandler'].map((point) => [`an own ${point} registered ${when} attach`, byServer(when, point)]))),
        }
        let leave = (port, on) => call(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => on })
        let earlies = {
            'content that is not legal': [undefined, (port, on) => post(port, { more: on }), F400, 'badRequest', 400],
            'options.timeout.server': [{ timeout: { server: WAIT } }, (port) => post(port), F503, 'unavailable', 503],
            'the client leaves': [undefined, leave, 'HANG', 'aborted', 499],
        }

        for (let [mode, attach] of Object.entries(modes)) {
            for (let [place, make] of Object.entries(places)) {
                it(`${mode}, by ${place}: the result of the request is kept with one record, and the stream is closed`, async function() {
                    for (let [early, [timeout, send, reply, kind, status]] of Object.entries(earlies)) {
                        logs.length = 0
                        let begin = genSignal()
                        let made = []
                        let { cfg, options, handler = () => 'x' } = make(lateOf(begin, made))
                        let m = await open({ attach, ...cfg }, handler, { ...timeout, ...options })
                        let r = await send(m.port, begin.on)
                        await until(() => made.length > 0, `the stream, ${early}`)
                        await until(() => made[0].closed && m.results.length > 0, `the end of the stream, ${early}`)
                        await turns()
                        assert.deepEqual([brief(r), m.results, logs.map(([k, , s]) => [k, s])], [reply, [{ gate: 'login', kind, status }], [[kind, status]]], early)
                    }
                })
            }

            it(`${mode}, the reply is not given yet: reported as sendFailed`, async function() {
                for (let [place, make] of Object.entries(places)) {
                    logs.length = 0
                    let { cfg, options, handler = () => 'x' } = make(missing)
                    let m = await open({ attach, ...cfg }, handler, options)
                    let r = await post(m.port)
                    await until(() => logs.length > 0, 'the record')
                    await turns()
                    let isEnded = place.endsWith('later') //處理函數交出時已出錯, 尚可回覆; 其餘於開始送出時才出錯, 連線即中斷
                    assert.deepEqual([brief(r), m.results.map(({ kind, status }) => [kind, status])], isEnded ? [F500_REPLY, [['badResponse', 500]]] : ['NaN', [['sendFailed', 500]]], place)
                    assert.equal(logs.length, 1, place)
                }
            })
        }

        it('self, by an own onRequest registered after attach: the result of the request is kept, and the stream is closed', async function() {
            for (let [early, records] of [['content that is not legal', [['badRequest', 400]]], ['the client leaves', []]]) { //沒有比對到路由者, 離開時沒有紀錄
                for (let make of [missing, () => new PassThrough()]) { //後者不會自行結束
                    logs.length = 0
                    let [, send, reply, kind, status] = earlies[early]
                    let begin = genSignal()
                    let made = []
                    let m = await open({ after: (server) => server.ext('onRequest', takeover(lateOf(begin, made, make))) }, () => 'x')
                    let r = await send(m.port, begin.on)
                    await until(() => made.length > 0 && made[0].closed && m.results.length > 0, `the end of the stream, ${early}`)
                    await turns()
                    assert.deepEqual([brief(r), m.results.map((v) => [v.kind, v.status]), logs.map(([k, , s]) => [k, s])], [reply, [[kind, status]], records], early)
                }
            }
        })
    })

    describe('a reply made by an own onRequest registered after attach when another one is given already', function() {

        it('what it has to close is closed once, and a stream is closed at once', async function() {
            let kinds = {
                'text': (req, close) => req.generateResponse('late', { variety: 'own', marshal: () => 'late', close }),
                'a stream': (req, close) => req.generateResponse(new PassThrough(), { variety: 'stream', close }),
            }
            for (let [what, make] of Object.entries(kinds)) {
                logs.length = 0
                let begin = genSignal()
                let made = null
                let seen = []
                let m = await open({
                    //回覆等到該串流關閉才送完
                    before: (server) => server.ext('onPreResponse', async (req, h) => {
                        await until(() => made !== null && (what === 'text' || made.source.destroyed), 'the end of the late one')
                        return h.continue
                    }),
                    after: (server) => server.ext('onRequest', async (req, h) => {
                        begin.fire('zz\r\n\r\n')
                        await until(() => req._isReplied === true, 'the reply')
                        made = make(req, () => seen.push(req.info.completed > 0))
                        return h.response(made).takeover()
                    }),
                }, () => 'x')
                let r = await post(m.port, { more: begin.on })
                await until(() => seen.length > 0 && m.results.length > 0, `the close, ${what}`)
                await turns()
                assert.deepEqual([brief(r), seen, m.results.map((v) => [v.kind, v.status]), logs.map(([k, , s]) => [k, s])], [F400, [true], [['badRequest', 400]], [['badRequest', 400]]], what)
            }
        })
    })

    describe('a stream given as the reply by an own onRequest registered after attach', function() {
        //比對路由之前即回覆者, 不經過路由層之出口與送出後之紀錄
        let give = (make) => (server) => server.ext('onRequest', (req, h) => h.response(make(req)).takeover())
        let gapOf = (act) => async (req, h) => {
            await act()
            await turns()
            return h.continue
        }
        let gaps = {
            'nothing in between': () => ({}),
            'an own asynchronous onPreResponse registered after attach': (act) => ({ late: (server) => server.ext('onPreResponse', gapOf(act)) }),
            'an own asynchronous onPreResponse registered before attach': (act) => ({ before: (server) => server.ext('onPreResponse', gapOf(act)), isEarly: true }),
        }
        let protos = {
            'HTTP/1.1': [undefined, (port) => call(port, 'GET', '/a', { headers: AUTH })],
            'HTTP/2': [genH2, (port) => call2(port, 'GET', '/a', { headers: AUTH })],
        }
        let SENT = ['sendFailed', 'the reply can not be sent', 500]
        let CLOSED = 'the stream is closed before its end'

        for (let [proto, [serverOpt, ask]] of Object.entries(protos)) {
            let start = ({ before, late = () => {} }, make) => kit.start({
                before,
                after: (server) => {
                    late(server)
                    give(make)(server)
                },
                opt: { funLog },
                serverOpt: serverOpt?.(),
                defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' },
            })
            let isBroken = (r) => r.status === 'ECONNRESET' || r.cut === 'ECONNRESET' || r.rst === 2

            it(`${proto}: one that fails before it is sent ends the request, with one record`, async function() {
                let breaks = {
                    'destroy': () => s.destroy(new RangeError('x')),
                    'emit and then destroy': () => {
                        s.emit('error', new RangeError('x'))
                        s.destroy()
                    },
                }
                let s = null
                for (let [gap, build, how] of Object.entries(gaps).flatMap(([k, v]) => Object.keys(breaks).map((b) => [k, v, b]))) {
                    logs.length = 0
                    let { isEarly = false, ...cfg } = build(breaks[how])
                    let m = await start(cfg, () => {
                        s = gap === 'nothing in between' ? missing() : new PassThrough()
                        return s
                    })
                    let r = await ask(m.port)
                    await until(() => m.results.length > 0 && logs.length > 0, `the result, ${gap}`)
                    await turns()
                    if (isEarly) { //到關卡時已出錯者, 尚可回覆
                        assert.deepEqual([brief(r), m.results, logs], [F500_REPLY, [{ gate: null, kind: 'badResponse', status: 500 }], [['badResponse', 'the stream is already ended', 500]]], `${gap}, ${how}`)
                    }
                    else {
                        assert.deepEqual([isBroken(r), r.body || '', m.results, logs], [true, '', [{ gate: null, kind: 'sendFailed', status: 500 }], [SENT]], `${gap}, ${how}`)
                    }
                }
            })

            it(`${proto}: one that ends early while it is sent is not taken as whole, with one record`, async function() {
                for (let [name, err, record, status] of [['breaks', new RangeError('x'), SENT, 500], ['is closed', undefined, ['sendFailed', CLOSED, 200], undefined]]) {
                    logs.length = 0
                    let m = await start({}, (req) => {
                        let s = new PassThrough()
                        s.write('part')
                        until(() => s.readableLength === 0 && req.raw.res.headersSent, 'the first part').then(() => s.destroy(err))
                        return s
                    })
                    let r = await ask(m.port)
                    await until(() => m.results.length > 0 && logs.length > 0, `the result, ${name}`)
                    await turns()
                    assert.deepEqual([isBroken(r), m.results.map((v) => v.kind), logs], [true, ['sendFailed'], [record]], name)
                    if (status !== undefined) {
                        assert.equal(m.results[0].status, status, name)
                    }
                }
            })

            it(`${proto}: one that does not fail is sent whole`, async function() {
                for (let [gap, build] of Object.entries(gaps)) {
                    let { before, late } = build(() => {})
                    let m = await start({ before, late }, () => {
                        let s = new PassThrough()
                        s.write('part')
                        setImmediate(() => s.end('done'))
                        return s
                    })
                    let r = await ask(m.port)
                    await until(() => m.results.length > 0, `the result, ${gap}`)
                    await turns()
                    assert.deepEqual([brief(r), r.cut, r.rst || 0, m.results, logs], ['200 partdone', undefined, 0, [{ gate: null, kind: '', status: 200 }], []], gap)
                }
            })
        }

        it('put in place of a reply that is given before the route is known, by an own onPreResponse registered before attach: one record, also when the route is known before it fails', async function() {
            for (let isKnown of [true, false]) {
                logs.length = 0
                let begin = genSignal()
                let failed = genSignal()
                let m = await kit.start({
                    before: (server) => server.ext('onPreResponse', (req, h) => {
                        let s = new PassThrough()
                        s.write('part')
                        until(() => req.raw.res.headersSent && (!isKnown || req.route.path === '/a'), 'the time to fail').then(() => {
                            s.destroy(new RangeError('x'))
                            failed.fire()
                        })
                        return h.response(s)
                    }),
                    after: (server) => server.ext('onRequest', async (req, h) => {
                        begin.fire('zz\r\n\r\n')
                        await until(() => req.raw.res.headersSent, 'the reply')
                        if (!isKnown) {
                            await failed.on
                        }
                        await turns()
                        return h.continue
                    }),
                    opt: { funLog },
                    defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' },
                })
                let r = await post(m.port, { more: begin.on })
                await until(() => m.results.length > 0 && logs.length > 0, 'the result')
                await turns()
                assert.deepEqual([r.headers['transfer-encoding'], r.body, m.results.map((v) => [v.kind, v.status]), logs], ['chunked', '4\r\npart\r\n', [['sendFailed', 500]], [SENT]], `known ${isKnown}`) //沒有結尾之0, 即不完整
            }
        })

        it('an own onPreResponse registered after attach throws: the same as when the reply is not a stream', async function() {
            let seen = []
            let make = { stream: () => new PassThrough().end('x'), text: () => 'x' }
            for (let name of Object.keys(make)) {
                logs.length = 0
                let m = await kit.start({
                    after: (server) => {
                        server.ext('onPreResponse', () => {
                            throw new RangeError('own')
                        })
                        give(make[name])(server)
                    },
                    opt: { funLog },
                    defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' },
                })
                let r = await call(m.port, 'GET', '/a')
                await until(() => m.results.length > 0, `the result, ${name}`)
                await turns()
                seen.push([r.status, m.results, [...logs]])
            }
            assert.deepEqual(seen[0], seen[1])
            assert.deepEqual(seen[1], [500, [{ gate: null, kind: '', status: 500 }], []])
        })

        it('registered before attach: it belongs to hapi, so its stream is not changed', async function() {
            let count = async (start) => {
                let s = null
                let server = kit.newServer()
                give((req) => {
                    s = new PassThrough()
                    s.end('x')
                    req.raw.res.once('finish', () => {
                        s.seen = [Object.hasOwn(s, 'emit'), s.listeners('error').length]
                    })
                    return s
                })(server)
                await start(server)
                assert.equal((await call(server.info.port, 'GET', '/a')).body, 'x')
                return s.seen
            }
            let alone = await count((server) => server.start())
            assert.deepEqual(await count((server) => kit.start({ server, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })), alone)
        })
    })

    describe('a stream given by the handler that fails before any of it is sent', function() {
        let SENT = ['sendFailed', 'the reply can not be sent', 500]
        let genErr = async function*() {
            throw new RangeError('x')
        }
        let makes = {
            'a generator that throws': () => Readable.from(genErr(), { objectMode: false }),
            'an error at the first read': () => new Readable({
                read() {
                    this.destroy(new RangeError('x'))
                },
            }),
            'a file that is missing': missing,
        }

        for (let [mode, attach] of Object.entries(modes)) {
            it(`${mode}, HTTP/2, a request with a body: the reply is not taken as whole, with one record`, async function() {
                for (let [name, make] of Object.entries(makes)) {
                    logs.length = 0
                    let m = await open({ attach, serverOpt: genH2() }, make)
                    let r = await call2(m.port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' })
                    await until(() => m.results.length > 0 && logs.length > 0, `the result, ${name}`)
                    await turns()
                    assert.deepEqual([r.rst, r.body, m.results, logs], [2, '', [{ gate: 'login', kind: 'sendFailed', status: 500 }], [SENT]], name)
                }
            })

            it(`${mode}, by emit, and is then closed, while an own onPreResponse registered after attach is running: the record has the error`, async function() {
                for (let serverOpt of [undefined, genH2]) {
                    logs.length = 0
                    let s = null
                    let after = (server) => server.ext('onPreResponse', async (req, h) => {
                        s.emit('error', new RangeError('x'))
                        s.destroy()
                        await turns()
                        return h.continue
                    })
                    let handler = () => {
                        s = new PassThrough()
                        return s
                    }
                    let m = await open({ attach, after, serverOpt: serverOpt?.() }, handler)
                    await (serverOpt === undefined ? post(m.port) : call2(m.port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' })).catch(() => {})
                    await until(() => m.results.length > 0 && logs.length > 0, 'the result')
                    await turns()
                    assert.deepEqual([m.results, logs], [[{ gate: 'login', kind: 'sendFailed', status: 500 }], [SENT]])
                }
            })
        }
    })

    describe('options.timeout.server is reached before the steps begin', function() {
        //伺服器層之onRequest期間即到期者, 路由仍已比對
        let late = (server) => server.ext('onRequest', async (req, h) => {
            await until(() => Date.now() - req.info.received > 40, 'the limit')
            return h.continue
        })
        let own = '{"statusCode":503,"error":"Service Unavailable","message":"Service Unavailable"}'
        for (let [name, isSelf, attach, reply, records] of [
            ['self, a route of the gate', false, undefined, F503, [TIME_UP]],
            ['external, a route of the gate', false, { external: true }, F503, [TIME_UP]],
            ['self, a route listed in selfGuarded', true, { selfGuarded: [{ method: 'POST', path: '/a' }] }, `503 ${own}`, []],
        ]) {
            //after為attach之後而gate.route之前: 註冊於gate.route之後者晚於路由層之出口, 失敗時不執行
            for (let [when, points] of [['before', ['before']], ['after', ['after']], ['before and after', ['before', 'after']]]) {
                it(`${name}: the reply of the route, and an own onPreResponse registered ${when} attach is run`, async function() {
                    let seen = []
                    let def = { method: 'POST', path: '/a', options: { timeout: { server: 20 } }, handler: () => 'x' }
                    let server = kit.newServer()
                    let put = (point) => points.includes(point) && server.ext('onPreResponse', (req, h) => {
                        seen.push(point)
                        return h.continue
                    })
                    late(server)
                    if (isSelf) {
                        server.route(def)
                    }
                    put('before')
                    let defs = () => {
                        put('after')
                        return isSelf ? [] : { ...def, gate: 'login' }
                    }
                    let m = await kit.start({ server, attach, opt: { funLog }, defs })
                    let r = await post(m.port)
                    await turns()
                    assert.deepEqual([brief(r), logs, seen], [reply, records, points])
                })
            }
        }
    })

    describe('what a request is kept by', function() {

        it('a request that is over is not kept by a timer that its handler has left', async function() {
            v8.setFlagsFromString('--expose-gc')
            let gc = vm.runInNewContext('gc')
            let timers = []
            let refs = []
            let handler = (req) => {
                refs.push(new WeakRef(req))
                timers.push(setTimeout(() => {}, 600000))
                return 'x'
            }
            try {
                for (let attach of Object.values(modes)) {
                    let m = await open({ attach }, handler)
                    for (let i = 0; i < 5; i++) {
                        assert.equal((await post(m.port)).status, 200)
                    }
                }
                await until(() => {
                    gc()
                    return refs.every((v) => v.deref() === undefined)
                }, 'the release of the requests')
                assert.equal(refs.length, 10)
            }
            finally {
                timers.forEach(clearTimeout)
            }
        })
    })

    describe('the streams that receive the body', function() {
        //解碼由測試控制
        let options = { payload: { maxBytes: 1000, timeout: 100 } }
        let head = [`Authorization: Bearer ${TOKEN}`, 'Content-Type: application/json', 'Content-Encoding: test']
        let genDecoder = () => {
            let begin = genSignal()
            let s = new PassThrough()
            let before = (server) => server.decoder('test', () => {
                begin.fire()
                return s
            })
            return { begin, before, late: () => s.write(Buffer.alloc(2000)) }
        }
        let ways = {
            499: [
                (port, on) => call(port, 'POST', '/a', { headers: { ...AUTH, ...JSON_TYPE, 'content-encoding': 'test', 'content-length': '9' }, body: '{', partial: true, leave: () => on }),
                'HANG',
                [['aborted', 499]],
            ],
            400: [
                (port, on) => rawCall(port, ['POST /a HTTP/1.1', 'Host: h.test', ...head, 'Transfer-Encoding: chunked'], '1\r\n{\r\n', on.then(() => 'zz\r\n')),
                F400,
                [['badRequest', 400]],
            ],
            408: [
                (port, on, late) => rawCall(port, ['POST /a HTTP/1.1', 'Host: h.test', ...head, 'Content-Length: 2'], '{', on.then(() => sleep(250)).then(late).then(() => '}')),
                fail(408, 'request timeout', 'bodyTimeout'),
                [['bodyTimeout', 408]],
            ],
        }

        for (let [mode, attach] of Object.entries(modes)) {
            for (let [name, [send, reply, records]] of Object.entries(ways)) {
                it(`${mode}, a request that ends with ${name}: one record, and the next request is served`, async function() {
                    let { begin, before, late } = genDecoder()
                    let m = await kit.start({ attach, before, limits: { ...LIMITS, grace: 5000 }, opt: { funLog }, defs: { method: 'POST', path: '/a', gate: 'login', options, handler: () => 'x' } })
                    let r = await send(m.port, begin.on, late)
                    await until(() => m.results.length > 0, 'the result')
                    late()
                    await turns()
                    assert.deepEqual([brief(r), m.results, logs.map(([kind, , status]) => [kind, status])], [reply, records.map(([kind, status]) => ({ gate: 'login', kind, status })), records])
                    await isServed(m)
                })
            }
        }

        it('a route listed in selfGuarded: the next request is served', async function() {
            let { begin, before, late } = genDecoder()
            let m = await kit.start({
                before: (server) => {
                    before(server)
                    server.route({ method: 'POST', path: '/a', options, handler: () => 'x' })
                },
                attach: { selfGuarded: [{ method: 'POST', path: '/a' }] },
                opt: { funLog },
                defs: { method: 'GET', path: '/b', gate: 'login', handler: () => 'x' },
            })
            await ways[499][0](m.port, begin.on)
            await until(() => m.results.length > 0, 'the result')
            late()
            await turns()
            await isServed(m)
        })

        describe('a body that is damaged while it is being received', function() {
            //規則R18: 接收本體之各串流由hapi處置錯誤, 本套件不另加監聽; 例外未被接住者, 測試程序之uncaughtException使該案失敗
            let uploads = fileURLToPath(new URL('./_tmp/api-early/', import.meta.url)) //存檔之路由所用
            before(() => fs.mkdirSync(uploads, { recursive: true }))
            after(() => fs.rmSync(uploads, { recursive: true, force: true }))

            //text, 壓縮後仍大於各緩衝之內容, 每列相異
            let text = Array.from({ length: 30000 }, (v, i) => `${i * 7919 % 100003},`).join('')
            let form = '--B\r\nContent-Disposition: form-data; name="f"; filename="f.txt"\r\nContent-Type: text/plain\r\n\r\n'
            let kinds = {
                'output data': [{}, 'text/plain', text],
                'output file': [{ output: 'file', uploads }, 'text/plain', text],
                'multipart, output data': [{ multipart: true }, 'multipart/form-data; boundary=B', form + text],
                'multipart, output file': [{ multipart: { output: 'file' }, uploads }, 'multipart/form-data; boundary=B', form + text],
            }
            let chunk = (buf) => Buffer.concat([Buffer.from(`${buf.length.toString(16)}\r\n`), buf, Buffer.from('\r\n')])
            let bad = Buffer.concat([chunk(Buffer.alloc(40000, 0xff)), chunk(Buffer.alloc(0))]) //末為結束之分塊: hapi收完其餘本體才送出失敗回覆

            //ends, 收到本體之前半後之處置, 回覆之狀態碼(沒有回覆者為''), 結果
            let ends = {
                'content that can not be inflated': [(sock) => sock.write(bad), '400', ['badRequest', 400]],
                'a length of the chunk that is not legal': [(sock) => sock.write('zz\r\n'), '400', ['badRequest', 400]],
                'the client leaves': [(sock) => sock.destroy(), '', ['aborted', 499]],
                'more content after payload.timeout': [(sock) => sleep(200).then(() => sock.write(bad)), '408', ['bodyTimeout', 408]],
            }

            //send, 以分塊傳送前半, 伺服器讀到內容後執行act; 連線關閉後回傳狀態碼文字
            let send = (port, headers, first, on, act) => new Promise((resolve) => {
                let out = ''
                let head = ['POST /a HTTP/1.1', 'Host: h.test', `Authorization: Bearer ${TOKEN}`, 'Transfer-Encoding: chunked', 'Connection: close', ...headers, '', '']
                let sock = net.connect(port, '127.0.0.1', () => sock.write(Buffer.concat([Buffer.from(head.join('\r\n')), chunk(first)])))
                sock.on('error', () => {})
                sock.on('data', (d) => {
                    out += d
                })
                sock.on('close', () => resolve(out.slice(9, 12)))
                on.then(() => act(sock))
            })

            let handler = () => 'x'
            let forms = {
                ...Object.fromEntries(Object.entries(modes).map(([mode, attach]) => [mode, (options) => ({ attach, defs: [{ method: 'POST', path: '/a', gate: 'login', options, handler }] })])),
                'selfGuarded': (options) => ({ attach: { selfGuarded: [{ method: 'POST', path: '/a' }] }, route: (server) => server.route({ method: 'POST', path: '/a', options, handler }) }),
            }
            for (let [mode, toCfg] of Object.entries(forms)) {
                for (let [end, [act, status, [kind, code]]] of Object.entries(ends)) {
                    it(`${mode}, ${end}: one reply, and the next request is served`, async function() {
                        for (let [name, [payload, type, body]] of Object.entries(kinds)) {
                            for (let isZip of [true, false]) {
                                if (!isZip && end === 'content that can not be inflated') {
                                    continue
                                }
                                if (name === 'output file' && end.includes('timeout')) { //hapi之payload.timeout對其無效
                                    continue
                                }
                                let title = `${name}, gzip ${isZip}`
                                let begin = genSignal()
                                let { attach, defs = [], route = () => {} } = toCfg({ payload: { maxBytes: 1e7, timeout: end.includes('timeout') ? 100 : 5000, ...payload } })
                                let m = await kit.start({
                                    attach,
                                    before: (server) => {
                                        server.ext('onRequest', (q, h) => { //peek於hapi讀到(解壓後之)內容時觸發
                                            q.events.once('peek', begin.fire)
                                            return h.continue
                                        })
                                        route(server)
                                    },
                                    limits: { ...LIMITS, grace: 5000 },
                                    opt: { funLog },
                                    defs: [...defs, { method: 'POST', path: '/b', gate: 'login', handler }],
                                })
                                let buf = isZip ? zlib.gzipSync(Buffer.from(body)) : Buffer.from(body)
                                let r = await send(m.port, [`Content-Type: ${type}`, ...(isZip ? ['Content-Encoding: gzip'] : [])], buf.subarray(0, buf.length / 2), begin.on, act)
                                await until(() => m.results.length > 0, 'the result')
                                await turns()
                                let isOurs = mode !== 'selfGuarded' //其結果由註冊它的套件決定
                                assert.deepEqual([r, m.results.map((v) => isOurs ? [v.kind, v.status] : v.status)], [status, [isOurs ? [kind, code] : code]], title)
                                assert.equal((await m.call('POST', '/b', { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' })).status, 200, title)
                            }
                        }
                    })
                }
            }
        })
    })

    describe('a handler that ends the connection by itself', function() {
        for (let [mode, attach] of Object.entries(modes)) {
            for (let [proto, serverOpt, send] of [['HTTP/1.1', undefined, call], ['HTTP/2', genH2(), call2]]) {
                it(`${mode}, ${proto}: aborted with one record`, async function() {
                    let handler = async (req) => {
                        req.raw.res.destroy()
                        await turns()
                        return 'x'
                    }
                    let m = await kit.start({ attach, opt: { funLog }, serverOpt, defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                    await send(m.port, 'GET', '/a', { headers: AUTH })
                    await until(() => m.results.length > 0, 'the result')
                    await turns()
                    assert.deepEqual([m.results, logs.map(([kind, , status]) => [kind, status])], [[{ gate: 'login', kind: 'aborted', status: 499 }], [['aborted', 499]]])
                })
            }
        }
    })

    describe('an own onPreResponse registered before attach that replaces failures', function() {
        let mine = (q, h) => h.response({ mine: q.response.output.statusCode }).code(q.response.output.statusCode)
        let swaps = {
            'with a reply': (q, h) => q.response.isBoom ? mine(q, h) : h.continue,
            'with takeover': (q, h) => q.response.isBoom ? mine(q, h).takeover() : h.continue,
        }
        let wrap = (q, h) => h.response({ all: q.response.source }).code(q.response.statusCode)

        for (let [mode, attach] of Object.entries(modes)) {
            for (let [name, swap] of Object.entries(swaps)) {
                it(`${mode}, ${name}: its reply is sent when there is content that is not legal after the body`, async function() {
                    let m = await open({ attach, before: (server) => server.ext('onPreResponse', swap) }, () => 'x')
                    for (let req of [{ body: '{"a' }, { type: 'application/xml' }]) {
                        m.results.length = 0
                        let r = await post(m.port, { ...req, tail: 'zz' })
                        await turns()
                        assert.deepEqual([brief(r), m.results, logs], ['400 {"mine":400}', [{ gate: 'login', kind: '', status: 400 }], []])
                    }
                    await isServed(m)
                })
            }

            it(`${mode}: another one that replaces its reply again still works`, async function() {
                //只有處理步驟之結果不採用, 其後之onPreResponse照常取代
                let swap = swaps['with a reply']
                let rows = {
                    'both before attach': { before: (server) => server.ext([swap, wrap].map((method) => ({ type: 'onPreResponse', method }))) },
                    'one after attach': { before: (server) => server.ext('onPreResponse', swap), after: (server) => server.ext('onPreResponse', wrap) },
                }
                for (let [when, cfg] of Object.entries(rows)) {
                    let go = genSignal()
                    let m = await open({ attach, ...cfg }, () => go.on, { timeout: { server: WAIT } })
                    let r = await post(m.port)
                    go.fire('late')
                    await turns()
                    assert.equal(r.status, 503, when)
                    assert.match(r.body, /^\{"all":.*mine.*503/, when)
                    assert.equal(m.results[0].status, 503, when)
                }
            })
        }
    })

    describe('what is used of hapi', function() {

        it('the members used by the rule are still there', async function() {
            //hapi升版後本案失敗者: 依規則帳本R17複查_keepReply
            let server = kit.newServer()
            let seen = []
            let look = (req, h) => {
                seen.push([typeof req._lifecycle, typeof req._reply, typeof req._setResponse, req._isReplied])
                return h.continue
            }
            server.ext('onRequest', look)
            server.ext('onPreResponse', look)
            server.route({ method: 'GET', path: '/a', handler: () => 'x' })
            assert.equal((await server.inject('/a')).statusCode, 200)
            assert.deepEqual(seen, [['function', 'function', 'function', false], ['function', 'function', 'function', true]])
        })

        it('no other member of hapi that is not public is used', function() {
            //規則帳本R17之清單; 本套件自己之名稱皆不以底線開頭(檔名除外), 故底線開頭者即為hapi者
            let dir = new URL('../src/', import.meta.url)
            let namesOf = (text) => {
                let code = text.replace(/\/\*[^]*?\*\//g, '').replace(/^import .*$/gm, '').replace(/(^|\s)\/\/.*$/gm, '$1')
                return code.match(/(?<![\w$])_[A-Za-z]\w*/g) || []
            }
            assert.deepEqual(namesOf(`import a from './_a.mjs'\n/* _b */\nreq._c?.() //_d\nlet { _e: f } = req; req['_g']`), ['_c', '_e', '_g'], 'what the search finds')
            let seen = {}
            for (let file of fs.readdirSync(dir).sort()) {
                for (let name of new Set(namesOf(fs.readFileSync(new URL(file, dir), 'utf8')))) {
                    seen[name] = [...(seen[name] || []), file]
                }
            }
            assert.deepEqual(seen, {
                _error: ['_genOutlet.mjs'],
                _isReplied: ['_keepReply.mjs'],
                _lifecycle: ['_keepReply.mjs'],
                _reply: ['_keepReply.mjs'],
                _setResponse: ['_keepReply.mjs'],
                _special: ['_isSpecial.mjs'], //不是成員, 為未知路徑與預檢之路由之method值
            })
        })

        it('a reply made from an error keeps it in _error', async function() {
            let seen = []
            let server = kit.newServer()
            server.events.on('response', ({ response }) => seen.push([response._error?.name, response.statusCode]))
            server.ext('onPreResponse', () => {
                throw new RangeError('x')
            })
            server.route({ method: 'GET', path: '/a', handler: () => 'x' })
            assert.equal((await server.inject('/a')).statusCode, 500)
            assert.deepEqual(seen, [['RangeError', 500]])
        })

        it('without them nothing is changed', function() {
            let fun = () => {}
            for (let req of [{}, { _reply: fun, _setResponse: fun }, { _lifecycle: fun, _setResponse: fun }, { _lifecycle: fun, _reply: fun }]) {
                let keys = Object.entries(req)
                keepReply(req, () => true)
                assert.deepEqual(Object.entries(req), keys)
            }
        })

        it('a stream made by the handler that fails while it is being sent: hapi changes the reply as before', async function() {
            //該串流出錯之事件仍屬處理函數, 而處理步驟已結束
            let seen = []
            let handler = (req) => {
                let s = new PassThrough()
                s.write('a')
                until(() => req.raw.res.headersSent, 'the headers').then(() => s.destroy(new RangeError('x')))
                return s
            }
            let before = (server) => {
                server.route({ method: 'GET', path: '/s', handler })
                server.events.on('response', (req) => seen.push([req.path, req.response.name]))
            }
            let m = await kit.start({ before, attach: { selfGuarded: [{ method: 'GET', path: '/s' }] }, defs: { method: 'GET', path: '/a', gate: 'login', handler } })
            for (let path of ['/s', '/a']) {
                await m.call('GET', path, { headers: AUTH })
            }
            await until(() => seen.length === 2, 'the results')
            assert.deepEqual(seen, [['/s', 'RangeError'], ['/a', 'RangeError']])
        })

        it('a route listed in selfGuarded whose stream fails while it is being sent: it belongs to the package that registers it, so there is no record', async function() {
            let handler = (req) => {
                let s = new PassThrough()
                s.write('a')
                until(() => req.raw.res.headersSent, 'the headers').then(() => s.destroy(new RangeError('x')))
                return s
            }
            let m = await kit.start({ before: (server) => server.route({ method: 'GET', path: '/s', handler }), attach: { selfGuarded: [{ method: 'GET', path: '/s' }] }, opt: { funLog }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })
            await m.call('GET', '/s')
            await until(() => m.results.length > 0, 'the result')
            await turns()
            assert.deepEqual([m.results.map((v) => [v.gate, v.kind]), logs], [[['selfGuarded', '']], []])
        })

        it('a route of others on an external server: its reply is chosen by hapi as before', async function() {
            let ask = async (start) => {
                let go = genSignal()
                let server = kit.newServer()
                server.ext('onPreResponse', async (req, h) => {
                    go.fire('late')
                    await turns()
                    return h.continue
                })
                server.route({ method: 'POST', path: '/a', options: { timeout: { server: WAIT } }, handler: () => go.on })
                await start(server)
                return brief(await post(server.info.port))
            }
            let alone = await ask((server) => server.start())
            assert.deepEqual([alone, await ask((server) => kit.start({ server, attach: { external: true } }))], ['200 late', '200 late'])
        })

        it('a route of others on an external server is not changed', async function() {
            //seenOf, 各路徑所交出之串流: 是否改寫了emit, 與error之監聽數
            let seenOf = async (paths, start) => {
                let seen = {}
                let handler = (req) => {
                    let s = new PassThrough()
                    s.end('x')
                    req.raw.res.once('finish', () => {
                        seen[req.path] = [Object.hasOwn(s, 'emit'), s.listeners('error').length]
                    })
                    return s
                }
                let server = kit.newServer()
                server.route({ method: 'GET', path: '/others', handler })
                await start(server, handler)
                server.ext('onRequest', (req, h) => req.path === '/own' ? h.response(handler(req)).takeover() : h.continue)
                for (let path of paths) {
                    assert.equal((await call(server.info.port, 'GET', path)).body, 'x')
                }
                return seen
            }
            let alone = await seenOf(['/others', '/own'], (server) => server.start())
            let { '/a': [isHeld, n], ...others } = await seenOf(['/others', '/own', '/a'], (server, handler) => kit.start({ server, attach: { external: true }, defs: { method: 'GET', path: '/a', gate: 'public', handler } }))
            assert.deepEqual(others, alone)
            assert.deepEqual([isHeld, n], [true, alone['/others'][1] + 2], 'one of the rule R18 and one of the outlet')
        })
    })

})
