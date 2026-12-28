import assert from 'assert/strict'
import { AUTH, BIN_TYPE, F401, F403, F404, F500, TOKEN, brief, call, call2, fail, genH2, sleep, until, useKit } from './tools/gateKit.mjs'


//規格2.2: 檢查函數之結果恰為true才通過; 2.3: 權杖標頭; 第4節第5步: 關卡自身拋錯一律401
//每個不通過之案皆斷言處理函數執行次數為0, 且紀錄不含檢查函數之錯誤文字(以SECRET為標記)
/* eslint no-throw-literal: 0, no-new-wrappers: 0 -- 刻意拋出非Error之值與使用Boolean物件 */


let SECRET = 'secret-text'
let never = () => new Promise(() => {})
let ok = () => 'reached'


//tagged, 自帶Symbol.toStringTag之Promise
let tagged = (p) => Object.defineProperty(p, Symbol.toStringTag, { value: 'Own' })


//GOODS, 等候後恰為true者
let GOODS = {
    'true': () => true,
    'a promise of true': async () => true,
    'a promise of true with a tag of its own': () => tagged(Promise.resolve(true)),
    'a thenable of true': () => ({ then: (resolve) => resolve(true) }),
}


//revoked, 任何讀取皆拋錯之物件
let revoked = () => {
    let { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    return proxy
}


//BADS, 等候後不為true者: [函數, 是否屬伺服器端之問題, 紀錄之原因]
let OTHER = 'returned a value other than true or false'
let BADS = {
    'false': [() => false, false, 'returned false'],
    'a promise of false': [async () => false, false, 'returned false'],
    'undefined': [() => undefined, true, OTHER],
    'null': [() => null, true, OTHER],
    '1': [() => 1, true, OTHER],
    '0': [() => 0, true, OTHER],
    'NaN': [() => NaN, true, OTHER],
    'an empty string': [() => '', true, OTHER],
    'the string true': [() => 'true', true, OTHER],
    'an object': [() => ({ ok: true }), true, OTHER],
    'the object { state: \'success\', msg: true }': [() => ({ state: 'success', msg: true }), true, OTHER],
    'a revoked proxy': [() => revoked(), true, 'threw'],
    'an array of true': [() => [true], true, OTHER],
    'new Boolean(true)': [() => new Boolean(true), true, OTHER],
    'a function': [() => () => true, true, OTHER],
    'a symbol': [() => Symbol('true'), true, OTHER],
    'a promise of 1': [async () => 1, true, OTHER],
    'a promise with a tag of its own that rejects': [() => tagged(Promise.reject(new Error(SECRET))), true, 'threw'],
    'an error object': [() => new Error(SECRET), true, OTHER],
    'throwing an error': [() => {
        throw new Error(SECRET)
    }, true, 'threw'],
    'throwing a string': [() => {
        throw SECRET
    }, true, 'threw'],
    'throwing undefined': [() => {
        throw undefined
    }, true, 'threw'],
    'throwing true': [() => {
        throw true
    }, true, 'threw'],
    'throwing an object with throwing getters': [() => {
        throw Object.defineProperty({}, 'code', {
            get() {
                throw new Error(SECRET)
            }
        })
    }, true, 'threw'],
    'throwing the timeout of another function': [() => {
        throw Object.assign(new Error(SECRET), { code: 'TIMEOUT', timeout: 5 })
    }, true, 'threw'],
    'throwing an error with only the same timeout': [() => {
        throw Object.assign(new Error(SECRET), { code: 'OTHER', timeout: 60 })
    }, true, 'threw'],
    'rejecting with an error': [async () => {
        throw new Error(SECRET)
    }, true, 'threw'],
    'rejecting with true': [() => Promise.reject(true), true, 'threw'],
    'a thenable that throws': [() => ({
        then() {
            throw new Error(SECRET)
        }
    }), true, 'threw'],
    'an object whose then can not be read': [() => Object.defineProperty({}, 'then', {
        get() {
            throw new Error(SECRET)
        }
    }), true, 'threw'],
    'never finishing': [never, true, 'is not finished in time'],
}


describe('api-checks', function() {
    let kit = useKit()

    //[選項鍵, 路由宣告, 失敗回覆, 種類, 狀態碼]
    let SIDES = [
        ['verify', 'login', F401, 'unauthorized', 401],
        ['can', { can: 'x' }, F403, 'forbidden', 403],
    ]
    for (let [key, gate, reply, kind, status] of SIDES) {

        describe(`the result of opt.${key}`, function() {

            for (let [name, fun] of Object.entries(GOODS)) {
                it(`${name} passes`, async function() {
                    let r = await kit.one(ok, { gate, opt: { [key]: fun } })
                    assert.deepEqual([brief(r), r.n, r.result], ['200 reached', 1, { gate, kind: '', status: 200 }])
                    assert.deepEqual(kit.logs, [])
                })
            }

            for (let [name, [fun, byServer, reason]] of Object.entries(BADS)) {
                it(`${name} is refused`, async function() {
                    let r = await kit.one(ok, { gate, opt: { [key]: fun, checkTimeoutMs: 60 } })
                    assert.deepEqual([brief(r), r.n, r.result], [reply, 0, { gate, kind, status }])
                    let code = { 'threw': 'Threw', 'is not finished in time': 'Timeout' }[reason] || 'BadValue'
                    let logs = kit.safes().map((v) => [v.kind, v.reason, v.reasonCode, v.status, v.route])
                    assert.deepEqual(logs, byServer ? [[kind, `${key} ${reason}`, `${key}${code}`, status, 'GET /a']] : [])
                    assert.equal(kit.texts().join().includes(SECRET), false)
                })
            }

            it('is refused with a body that is not read', async function() {
                let r = await kit.one(ok, { method: 'POST', gate, opt: { [key]: () => 1 }, req: { headers: { ...AUTH, ...BIN_TYPE, 'content-length': '40000000' }, body: 'abc', partial: true } })
                assert.deepEqual([brief(r), r.n, r.headers.connection], [reply, 0, 'close'])
            })

            for (let [name, late] of [['resolves true', (resolve) => resolve(true)], ['rejects', (resolve, reject) => reject(new Error(SECRET))]]) {
                it(`a check that ${name} after its limit has no effect`, async function() {
                    let n = 0
                    let settle = null //收到回覆之後才使檢查完成
                    let fun = () => new Promise((resolve, reject) => {
                        settle = () => late(resolve, reject)
                    })
                    let r = await kit.one(() => ++n, { gate, opt: { [key]: fun, checkTimeoutMs: 40 } })
                    assert.equal(brief(r), reply)
                    settle()
                    let r2 = await r.m.call('GET', '/nope')
                    assert.equal(brief(r2), F404)
                    assert.deepEqual([n, kit.logs.length], [0, 1])
                })
            }

            it('a check within its limit passes', async function() {
                let fun = async () => {
                    await sleep(60)
                    return true
                }
                assert.equal(brief(await kit.one(ok, { gate, opt: { [key]: fun, checkTimeoutMs: 5000 } })), '200 reached')
            })

        })

    }

    describe('how the checks are called', function() {

        it('verify gets token, method, path and req; can also gets name', async function() {
            let seen = []
            let keep = (v) => {
                seen.push([Object.keys(v).sort(), v.name, v.token, v.method, v.path, v.req.params.id, v.req.payload])
                return true
            }
            let m = await kit.start({ opt: { verify: keep, can: keep }, defs: { method: 'POST', path: '/items/{id}', gate: { can: 'item.edit' }, handler: ok } })
            assert.equal(brief(await m.call('POST', '/items/5?x=1', { headers: AUTH, body: '{"a":1}' })), '200 reached')
            assert.deepEqual(seen, [
                [['method', 'path', 'req', 'token'], undefined, TOKEN, 'POST', '/items/{id}', '5', undefined],
                [['method', 'name', 'path', 'req', 'token'], 'item.edit', TOKEN, 'POST', '/items/{id}', '5', undefined],
            ])
        })

        it('what verify writes on its argument is not seen by can', async function() {
            let seen = []
            let verify = (v) => {
                v.token = 'other'
                v.method = 'GET'
                return true
            }
            await kit.one(ok, { method: 'POST', gate: { can: 'x' }, opt: { verify, can: ({ token, method }) => seen.push([token, method]) > 0 } })
            assert.deepEqual(seen, [[TOKEN, 'POST']])
        })

        it('verify is also called without a token, and can use other credentials of the request', async function() {
            let verify = ({ token, req }) => token === '' && req.headers['x-user'] === 'me'
            assert.equal(brief(await kit.one(ok, { opt: { verify }, req: { headers: { 'x-user': 'me' } } })), '200 reached')
            assert.equal(brief(await kit.one(ok, { opt: { verify }, req: { headers: {} } })), F401)
        })

        it('can is not called when verify does not pass; neither is called on a public route', async function() {
            let seen = []
            let mark = (k, v) => () => {
                seen.push(k)
                return v
            }
            let r = await kit.one(ok, { gate: { can: 'x' }, opt: { verify: mark('verify', false), can: mark('can', true) } })
            assert.deepEqual([brief(r), r.n, seen], [F401, 0, ['verify']])
            r = await kit.one(ok, { gate: 'public', opt: { verify: mark('verify', false), can: mark('can', true) } })
            assert.deepEqual([brief(r), r.n, seen], ['200 reached', 1, ['verify']])
        })

        it('the limit applies to each of the two checks', async function() {
            let slow = async () => {
                await sleep(600)
                return true
            }
            assert.equal(brief(await kit.one(ok, { gate: { can: 'x' }, opt: { verify: slow, can: slow, checkTimeoutMs: 1100 } })), '200 reached')
        })

        it('checks for requests at the same time do not affect each other', async function() {
            let verify = async ({ token }) => {
                await sleep(token === 'slow' ? 60 : 5)
                return token !== 'bad'
            }
            let m = await kit.start({ opt: { verify }, defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            let ask = async (token) => (await m.call('GET', '/a', { headers: { authorization: `Bearer ${token}` } })).status
            let tokens = Array.from({ length: 30 }, (_, i) => ['slow', 'bad', 'good'][i % 3])
            assert.deepEqual(await Promise.all(tokens.map(ask)), tokens.map((v) => v === 'bad' ? 401 : 200))
        })

    })

    describe('while a check is running', function() {

        it('a client that leaves: the handler is not run and the result is aborted', async function() {
            let isAsked = false
            let release
            let n = 0
            let verify = () => new Promise((resolve) => {
                isAsked = true
                release = resolve
            })
            let m = await kit.start({ opt: { verify, can: () => ++n > 0 }, defs: { method: 'GET', path: '/a', gate: { can: 'x' }, handler: () => ++n } })
            let r = await m.call('GET', '/a', { leave: () => until(() => isAsked) })
            assert.equal(r.status, 'HANG')
            await until(() => m.results.length > 0)
            release(true)
            await sleep(30)
            assert.deepEqual([n, m.results], [0, [{ gate: { can: 'x' }, kind: 'aborted', status: 499 }]])
        })

        for (let [name, value] of [['passes', true], ['refuses', false]]) {
            it(`options.timeout.server is reached: 503, also when the check ${name} later`, async function() {
                let n = 0
                let settle = null //收到503之後才使檢查完成
                let verify = () => new Promise((resolve) => {
                    settle = () => resolve(value)
                })
                let r = await kit.one(() => ++n, { opt: { verify }, options: { timeout: { server: 50 } } })
                assert.deepEqual([brief(r), r.result], [fail(503, 'service unavailable', 'unavailable'), { gate: 'login', kind: 'unavailable', status: 503 }])
                settle()
                await sleep(20)
                assert.equal(n, 0)
                assert.deepEqual(kit.safes().map((v) => v.reason), ['timeout.server reached'])
            })

            for (let [key, gate] of [['verify', 'login'], ['can', { can: 'x' }]]) {
                it(`the 503 being made is not changed when ${key} ${name} at that moment`, async function() {
                    //toReply於組成503時執行, 於此時使檢查完成: 503已定而尚未送完
                    let finish = null
                    let check = () => new Promise((resolve) => {
                        finish = () => resolve(value)
                    })
                    let toReply = ({ kind }) => {
                        finish()
                        return { no: kind }
                    }
                    let r = await kit.one(ok, { gate, opt: { [key]: check, toReply }, options: { timeout: { server: 50 } } })
                    assert.deepEqual([brief(r), r.n, r.result], ['503 {"no":"unavailable"}', 0, { gate, kind: 'unavailable', status: 503 }])
                    assert.deepEqual(kit.safes().map((v) => v.reason), ['timeout.server reached'])
                })
            }
        }

        //hapi於請求結束後仍會執行排在關卡之後之onPreAuth: 沒有通過者不得到達; 通過者為對照
        for (let [key, gate] of [['verify', 'login'], ['can', { can: 'x' }]]) {
            for (let [name, options] of [['the client left', {}], ['options.timeout.server was reached', { timeout: { server: 50 } }]]) {
                it(`${key} finishes after ${name}: an own onPreAuth after the gate runs only when it passes`, async function() {
                    for (let value of [false, 'throws', true]) {
                        let settle = null
                        let ran = []
                        let check = () => new Promise((resolve, reject) => {
                            settle = () => value === 'throws' ? reject(new Error(SECRET)) : resolve(value)
                        })
                        let after = (server) => server.ext('onPreAuth', (q, h) => {
                            ran.push(q.path)
                            return h.continue
                        })
                        let isLeft = options.timeout === undefined
                        let r = await kit.one(ok, { gate, after, options, opt: { [key]: check }, req: isLeft ? { leave: () => until(() => settle !== null) } : {} })
                        settle()
                        if (value === true) {
                            await until(() => ran.length > 0, 'the own onPreAuth')
                        }
                        await sleep(20)
                        assert.deepEqual([ran, r.n], [value === true ? ['/a'] : [], 0], String(value))
                        assert.deepEqual(r.m.results, [isLeft ? { gate, kind: 'aborted', status: 499 } : { gate, kind: 'unavailable', status: 503 }])
                    }
                })
            }
        }

    })

    describe('the gate itself throws', function() {

        //breakRaw, 於關卡之後改壞請求之原始標頭, 使路由層之關卡讀取時拋錯
        let breakRaw = (server) => server.ext('onRequest', (req, h) => {
            req.raw.req.rawHeaders = 5
            return h.continue
        })

        for (let gate of ['login', { can: 'x' }, 'public']) {
            it(`answers 401 on a route with ${JSON.stringify(gate)}`, async function() {
                let r = await kit.one(ok, { gate, opt: { can: () => true }, after: breakRaw })
                assert.deepEqual([brief(r), r.n, r.result], [F401, 0, { gate, kind: 'unauthorized', status: 401 }])
                assert.deepEqual(kit.safes(), [{ kind: 'unauthorized', reason: 'the gate threw', reasonCode: 'gateThrew', status: 401, route: 'GET /a', errType: 'TypeError' }])
            })
        }

        it('answers 500 before the route is known', async function() {
            let r = await kit.one(ok, { before: breakRaw })
            assert.deepEqual([brief(r), r.n], [F500, 0])
        })

        it('a request that did not pass through the route extension is not handled', async function() {
            //模擬路由層之onPreAuth因故沒有執行: 移除已註冊路由之關卡擴充點
            let n = 0
            let seen = []
            let opt = { funLog: (label, safe, detail) => seen.push(detail.message) }
            let m = await kit.start({ opt, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => ++n }, noStart: true })
            let route = m.server.table()[0]
            route._cycle = route._cycle.filter((f) => f !== route._extensions.onPreAuth)
            await m.server.start()
            let r = await call(m.server.info.port, 'GET', '/a', { headers: AUTH })
            assert.deepEqual([brief(r), n], [F500, 0])
            await until(() => seen.length > 0, 'the log entry')
            assert.deepEqual(seen, ['the request did not pass the gate'])
        })

    })

    describe('reading the token', function() {

        it('authorization accepts only one Bearer token', async function() {
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            let ask = async (v) => (await m.call('GET', '/a', { headers: v === undefined ? {} : { authorization: v } })).status
            for (let v of [`Bearer ${TOKEN}`, `bearer ${TOKEN}`, `BEARER   ${TOKEN}`, `Bearer ${TOKEN}  `]) {
                assert.equal(await ask(v), 200, v)
            }
            for (let v of [undefined, '', 'Bearer', 'Bearer ', TOKEN, `Basic ${TOKEN}`, `Bearer${TOKEN}`, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`, `Bearer ${TOKEN.toUpperCase()}`, `Bearer ${TOKEN} x`, `Bearer ${TOKEN},${TOKEN}`, `x Bearer ${TOKEN}`]) {
                assert.equal(await ask(v), 401, v)
            }
        })

        it('no token and a wrong token are both logged to funLog, without the token', async function() {
            let seen = []
            let opt = { funLog: (label, safe) => seen.push([label, safe]) }
            await kit.one(ok, { opt, req: { headers: {} } })
            await kit.one(ok, { opt, req: { headers: { authorization: 'Bearer wrong-one' } } })
            assert.deepEqual(seen, [['no token', 'noToken'], ['wrong token', 'wrongToken']].map(([reason, reasonCode]) => ['[w-serv-gate] request failed', { kind: 'unauthorized', reason, reasonCode, status: 401, route: 'GET /a' }]))
        })

        it('a repeated token header counts as no token', async function() {
            let headers = ['Host', 'a', 'Authorization', `Bearer ${TOKEN}`, 'authorization', `Bearer ${TOKEN}`]
            let r = await kit.one(ok, { req: { headers } })
            assert.deepEqual([brief(r), r.n], [F401, 0])
            headers = ['Host', 'a', 'X-Token', TOKEN, 'x-token', TOKEN]
            r = await kit.one(ok, { opt: { tokenHeader: 'x-token' }, req: { headers } })
            assert.deepEqual([brief(r), r.n], [F401, 0])
            assert.deepEqual(kit.logs, []) //屬請求端造成之拒絕, 不是關卡拋錯
        })

        it('on HTTP/2 a cookie sent as several headers is one token, joined as the cookie it was; other headers and HTTP/1.1 are still refused', async function() {
            //RFC 9113第8.2.3節: 請求端可拆開cookie, 接收端須以'; '接回
            let parts = ['sid=abc', 'lang=zh', 'theme=dark']
            for (let [tokenHeader, h2, values, token] of [
                ['cookie', true, parts.slice(0, 1), 'sid=abc'],
                ['cookie', true, parts.slice(0, 2), 'sid=abc; lang=zh'],
                ['cookie', true, parts, 'sid=abc; lang=zh; theme=dark'],
                ['cookie', false, parts.slice(0, 2), ''],
                ['x-token', true, parts.slice(0, 2), ''],
                ['x-token', false, parts.slice(0, 2), ''],
            ]) {
                let seen = []
                let verify = (arg) => {
                    let names = arg.req.raw.req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === tokenHeader)
                    seen.push([names.length, arg.token])
                    return arg.token !== ''
                }
                let m = await kit.start({
                    opt: { tokenHeader, verify },
                    serverOpt: h2 ? genH2() : undefined,
                    defs: { method: 'GET', path: '/a', gate: 'login', options: { state: { parse: false } }, handler: (q, h) => ({ token: m.gate.tokenOf(q) }) },
                })
                let r = h2
                    ? await call2(m.port, 'GET', '/a', { headers: { [tokenHeader]: values } })
                    : await m.call('GET', '/a', { headers: ['Host', 'a', ...values.flatMap((v) => [tokenHeader, v])] })
                let name = `${tokenHeader} ${h2 ? 'HTTP/2' : 'HTTP/1.1'} ${values.length}`
                assert.deepEqual(seen, [[values.length, token]], name) //前者證明確實拆成數個標頭送達
                assert.equal(brief(r), token === '' ? F401 : `200 ${JSON.stringify({ token })}`, name)
            }
        })

        it('no token is given to verify as an empty string', async function() {
            for (let tokenHeader of ['authorization', 'x-token']) {
                for (let headers of [['Host', 'a'], ['Host', 'a', tokenHeader, ''], ['Host', 'a', tokenHeader, 'Bearer a', tokenHeader, 'Bearer a']]) {
                    let seen = []
                    await kit.one(ok, { opt: { tokenHeader, verify: ({ token }) => seen.push(token) > 0 }, req: { headers } })
                    assert.deepEqual(seen, [''], `${tokenHeader} ${headers}`)
                }
            }
        })

        it('a header whose value is the name of another header is not counted as that header', async function() {
            assert.equal(brief(await kit.one(ok, { req: { headers: { ...AUTH, 'x-a': 'authorization', 'x-b': 'host' } } })), '200 reached')
        })

        it('another header takes its whole value, and authorization is then not read', async function() {
            let m = await kit.start({ opt: { tokenHeader: 'X-Api-Token' }, defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            let ask = async (headers) => m.call('GET', '/a', { headers })
            assert.equal(brief(await ask({ 'x-api-token': TOKEN })), '200 reached')
            assert.equal(brief(await ask({ 'x-api-token': `  ${TOKEN} ` })), '200 reached')
            for (let headers of [AUTH, { 'x-api-token': `Bearer ${TOKEN}` }, { 'x-api-token': '' }, { 'x-api-token': `${TOKEN} ${TOKEN}` }]) {
                let r = await ask(headers)
                assert.equal(brief(r), F401)
                assert.equal(r.headers['www-authenticate'], undefined)
            }
        })

        it('the value of another header may have spaces and characters other than ASCII, only spaces and tabs at both ends are removed', async function() {
            let nbsp = '\u{a0}' //以UTF-8送出之文字(如'à')其最後一個位元組可能為此值, 不屬標頭之空白
            for (let [tokenHeader, sent, token] of [
                ['x-auth', 'Token abc', 'Token abc'],
                ['x-auth', 'Bearer abc', 'Bearer abc'],
                ['x-auth', ' \t Token \t abc \t ', 'Token \t abc'],
                ['x-auth', `${nbsp}\u{e9}t\u{c3}${nbsp}`, `${nbsp}\u{e9}t\u{c3}${nbsp}`],
                ['x-auth', ' \t ', ''],
                ['cookie', 'sid=abc; lang=zh', 'sid=abc; lang=zh'],
                ['cookie', 'sid=abc; lang=zh; theme="a b"', 'sid=abc; lang=zh; theme="a b"'],
            ]) {
                let seen = []
                let verify = (arg) => {
                    seen.push(arg.token)
                    return arg.token !== ''
                }
                let m = await kit.start({ opt: { tokenHeader, verify }, defs: { method: 'GET', path: '/a', gate: 'login', options: { state: { parse: false } }, handler: (q, h) => ({ token: m.gate.tokenOf(q) }) } })
                let reply = token === '' ? F401 : `200 ${JSON.stringify({ token })}`
                assert.equal(brief(await m.call('GET', '/a', { headers: { [tokenHeader]: sent } })), reply)
                let r = await m.server.inject({ url: '/a', headers: { [tokenHeader]: sent } }) //標頭頭尾之空白未經Node去除
                assert.equal(`${r.statusCode} ${r.payload}`, reply)
                assert.deepEqual(seen, [token, token], JSON.stringify(sent))
            }
        })

        it('opt.token is compared with the whole value of another header', async function() {
            let m = await kit.start({ opt: { tokenHeader: 'cookie' }, defs: { method: 'GET', path: '/a', gate: 'login', options: { state: { parse: false } }, handler: ok } })
            for (let [cookie, status] of [[TOKEN, 200], [`${TOKEN}; lang=zh`, 401], [`sid=${TOKEN}`, 401], [`Token ${TOKEN}`, 401]]) {
                assert.equal((await m.call('GET', '/a', { headers: { cookie } })).status, status, cookie)
            }
        })

        it('401 has www-authenticate when the header is authorization', async function() {
            let r = await kit.one(ok, { req: { headers: {} } })
            assert.equal(r.headers['www-authenticate'], 'Bearer')
            assert.equal(r.headers['content-type'], 'application/json; charset=utf-8')
        })

        it('tokenOf gives the token of the request, also unverified on a public route', async function() {
            let read = (req, h, gate) => ({ token: gate.tokenOf(req) })
            assert.equal(brief(await kit.one(read, { gate: 'login' })), `200 {"token":"${TOKEN}"}`)
            assert.equal(brief(await kit.one(read, { gate: 'public', req: { headers: { authorization: 'Bearer any' } } })), '200 {"token":"any"}')
            assert.equal(brief(await kit.one(read, { gate: 'public', req: { headers: {} } })), '200 {"token":""}')
        })

        it('the longest token and all visible characters are accepted', async function() {
            let token = Array.from({ length: 4096 }, (_, i) => String.fromCharCode(33 + i % 94)).join('')
            for (let tokenHeader of ['authorization', 'x-token']) {
                let value = tokenHeader === 'authorization' ? `Bearer ${token}` : token
                assert.equal(brief(await kit.one(ok, { opt: { token, tokenHeader }, req: { headers: { [tokenHeader]: value } } })), '200 reached')
            }
        })

    })

    describe('other ways to reach a route', function() {

        it('HEAD of a guarded GET route is guarded', async function() {
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            assert.equal((await m.call('HEAD', '/a')).status, 401)
            assert.equal((await m.call('HEAD', '/a', { headers: AUTH })).status, 200)
        })

        it('server.inject is guarded, also with injected credentials', async function() {
            let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: 'login', handler: ok }, noStart: true })
            await m.server.initialize()
            let ask = async (o) => {
                let r = await m.server.inject({ method: 'POST', url: '/a', ...o })
                return `${r.statusCode} ${r.payload}`
            }
            assert.equal(await ask({}), F401)
            assert.equal(await ask({ auth: { strategy: 'x', credentials: { user: 'me' } } }), F401)
            assert.equal(await ask({ headers: AUTH }), '200 reached')
        })

        it('the path is matched as hapi matches it, and other spellings do not reach the handler unguarded', async function() {
            let n = 0
            let m = await kit.start({ defs: { method: 'GET', path: '/api/a', gate: 'login', handler: () => ++n } })
            for (let path of ['/api/a', '/api/a/', '/API/a', '/api//a', '/api/%61', '/api/./a', '/x/../api/a', '//api/a', '/api/a?gate=public', '/api/a%2f']) {
                assert.ok([401, 404, 400].includes((await m.call('GET', path)).status), path)
            }
            assert.equal(n, 0)
        })

    })

})
