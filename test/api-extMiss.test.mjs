import assert from 'assert/strict'
import genExtMiss from '../src/genExtMiss.mjs'
import isNoPath from '../src/isNoPath.mjs'
import { AUTH, call, call2, genH2, rawCall, throwsWith, until, useKit } from './tools/gateKit.mjs'


//公開函數genExtMiss與isNoPath(README〈未命中路由之請求〉): 掛於沒有關卡之hapi伺服器
//放行與否以其後之onRequest得知: 擴充依註冊次序執行, 放行者由它回200 passed, 故不經hapi之後續處理


let miss = (statusCode, error) => JSON.stringify({ statusCode, error, message: error })
let M404 = `404 ${miss(404, 'Not Found')}`
let M400 = `400 ${miss(400, 'Bad Request')}`
let PASS = '200 passed'
let SCHEME = { ':scheme': 'x' } //node之http2用戶端對http只收以/起首之:path


//BODIES, 本體: 後兩者只送出少部分, 收完才回覆者即等到逾時
let BODIES = {
    'no body': [[], ''],
    'content-length 0': [['Content-Length: 0'], ''],
    'content-length': [['Content-Length: 52428800'], 'abcde'],
    'chunked': [['Transfer-Encoding: chunked'], '5\r\nabcde\r\n'],
}


describe('api-extMiss', function() {
    let kit = useKit()
    let handler = () => 'x'

    //open, 掛上genExtMiss之伺服器(ext為null者不掛); before與after為其前後之處理
    let open = async ({ opt, hasExt = true, serverOpt, before = () => {}, after = () => {} } = {}) => {
        let server = kit.newServer({ debug: false, ...serverOpt })
        server.route([
            { method: ['GET', 'POST'], path: '/hit', handler },
            { method: 'POST', path: '/p/{id}', handler },
            { method: 'OPTIONS', path: '/own', handler },
            { method: 'POST', path: '/v', vhost: 'v.test', handler },
        ])
        before(server)
        if (hasExt) {
            server.ext('onRequest', genExtMiss(server, opt))
        }
        after(server)
        await server.start()
        return { server, port: server.info.port }
    }
    let pass = (server) => server.ext('onRequest', (req, h) => h.response('passed').takeover())
    let ask = (port, method, target, [headers, body] = BODIES['no body'], host = 'h.test') => {
        return rawCall(port, [`${method} ${target} HTTP/1.1`, `Host: ${host}`, 'Connection: keep-alive', ...headers], body)
    }

    describe('isNoPath', function() {
        let targets = {
            '/': false,
            '/a?b': false,
            '/a%zz': false,
            'http://h.test': false,
            'http://h.test/a': false,
            'x://h': true,
            'x://h?q': true,
            'x://h/a': false,
            '*': false, //OPTIONS *, 網址無法解析, 由hapi自己回400
        }
        //以下HTTP/1.1由node之解析器拒收, 只有HTTP/2送得到
        let targets2 = {
            '/a': false,
            'x://h': true,
            'mailto:a': true,
            'mailto:a?q': true,
            'mailto:a/b': false,
            'data:,a': true,
            'abc': false, //網址無法解析, 由hapi自己回400
        }
        let open2 = async (serverOpt) => {
            let server = kit.newServer(serverOpt)
            server.ext('onRequest', (req, h) => h.response(String(isNoPath(req))).takeover())
            await server.start()
            return server.info.port
        }
        for (let [target, expected] of Object.entries(targets)) {
            it(`${target}: ${expected}`, async function() {
                let r = await rawCall(await open2(), [`${target === '*' ? 'OPTIONS' : 'POST'} ${target} HTTP/1.1`, 'Host: h.test', 'Content-Length: 0'])
                assert.deepEqual([r.status, r.body], [200, String(expected)])
            })
        }
        for (let [target, expected] of Object.entries(targets2)) {
            it(`HTTP/2, ${target}: ${expected}`, async function() {
                let r = await call2(await open2(genH2()), 'POST', target, { headers: SCHEME })
                assert.deepEqual([r.status, r.body], [200, String(expected)])
            })
        }
    })

    describe('which requests are refused', function() {
        //TARGETS, [方法, 目標, 不帶本體時, 帶本體時, 主機名稱]; 只處置帶本體者之設定, 不帶本體時一律放行
        let TARGETS = {
            'a route': ['POST', '/hit', PASS, PASS],
            'a route with a parameter': ['POST', '/p/1', PASS, PASS],
            'HEAD of a GET route': ['HEAD', '/hit', '200', '200'],
            'a path without a route': ['POST', '/none', M404, M404],
            'GET, a path without a route': ['GET', '/none', M404, M404],
            'another method of a route': ['PUT', '/hit', M404, M404],
            'a parameter that can not be decoded': ['POST', '/p/%zz', M400, M400],
            'a route of a vhost': ['POST', '/v', PASS, PASS, 'v.test'],
            'a route of a vhost, with a port': ['POST', '/v', PASS, PASS, 'v.test:81'],
            'a route of a vhost, by another host': ['POST', '/v', M404, M404, 'h.test'],
            'a route, by a host that can not be used in a URL': ['POST', '/hit', PASS, PASS, 'h.test:99999'],
            'a path without a route, by a host that can not be used in a URL': ['POST', '/none', M404, M404, 'h.test:99999'],
            'OPTIONS of a path without a route': ['OPTIONS', '/none', M404, M404],
            'OPTIONS of a route without one of its own': ['OPTIONS', '/hit', M404, M404],
            'OPTIONS of a route of its own': ['OPTIONS', '/own', PASS, PASS],
            'a URL with a route': ['POST', 'http://h.test/hit', PASS, PASS],
            'a URL without a route': ['POST', 'http://h.test/none', M404, M404],
            'a target without a path': ['POST', 'x://h', M400, M400],
        }

        //hapi於有路由設定cors時, 對全部OPTIONS建立預檢之路由; 預檢不帶本體
        for (let [path, without, withBody] of [['/none', PASS, M404], ['/hit', PASS, M404], ['/own', PASS, PASS]]) {
            it(`routes.cors, OPTIONS ${path}: ${withBody === PASS ? 'passed' : 'refused only with a body'}`, async function() {
                let { port } = await open({ serverOpt: { routes: { cors: true } }, after: pass })
                let rows = []
                for (let [name, body] of Object.entries(BODIES)) {
                    let isSent = ['content-length', 'chunked'].includes(name)
                    let r = await ask(port, 'OPTIONS', path, [[...body[0], ...(isSent ? [] : ['Connection: close'])], body[1]])
                    rows.push(`${r.status} ${r.body}`)
                }
                assert.deepEqual(rows, [without, without, withBody, withBody])
            })
        }

        //HTTP/2之請求目標; 帶本體者宣告長度而不送完
        let TARGETS2 = {
            '/hit': [PASS, PASS],
            '/none': [M404, M404],
            'x:a/hit': [PASS, PASS], //沒有主機名稱之網址, hapi自第一個/起比對
            'x:a/none': [M404, M404],
            'x://h': [M400, M400],
            'mailto:a': [M400, M400],
            'abc': [PASS, PASS], //網址無法解析, hapi立即回400而不收本體
        }
        for (let onlyBody of [false, true]) {
            for (let [target, [without, withBody]] of Object.entries(TARGETS2)) {
                it(`onlyBody ${onlyBody}, HTTP/2, ${target}`, async function() {
                    let { port } = await open({ opt: { onlyBody }, serverOpt: genH2(), after: pass })
                    let rs = await Promise.all([
                        call2(port, 'POST', target, { headers: SCHEME }),
                        call2(port, 'POST', target, { headers: { ...SCHEME, 'content-length': '52428800' }, body: 'abcde', stay: true, ms: 1000 }),
                    ])
                    assert.deepEqual(rs.map((r) => `${r.status} ${r.body}`), [onlyBody ? PASS : without, withBody])
                })
            }
        }

        for (let onlyBody of [false, true]) {
            for (let [name, [method, target, without, withBody, host]] of Object.entries(TARGETS)) {
                it(`onlyBody ${onlyBody}, ${name}`, async function() {
                    let { port } = await open({ opt: onlyBody ? { onlyBody } : undefined, after: pass })
                    let rows = await Promise.all(Object.values(BODIES).map(async (body, i) => {
                        let isSent = i > 1
                        let r = await ask(port, method, target, [[...body[0], ...(isSent ? [] : ['Connection: close'])], body[1]], host)
                        return `${r.status} ${r.body}`.trim()
                    }))
                    let small = onlyBody ? (method === 'HEAD' ? '200' : PASS) : without
                    assert.deepEqual(rows, [small, small, withBody, withBody])
                })
            }
        }
    })

    describe('the reply', function() {

        for (let cors of [false, { origin: ['*'], credentials: true }]) {
            it(`is the one hapi makes for the same request, routes.cors ${cors !== false}`, async function() {
                //不帶本體時hapi自己即回覆, 兩者逐項相同(Date除外)
                let serverOpt = { routes: { cors } }
                let ours = await open({ serverOpt })
                let hapis = await open({ serverOpt, hasExt: false })
                for (let [method, target] of [['POST', '/none'], ['GET', '/none'], ['HEAD', '/none'], ['PUT', '/hit'], ['POST', '/p/%zz'], ['OPTIONS', '/hit'], ['POST', '/v']]) {
                    let rows = await Promise.all([ours, hapis].map(async ({ port }) => {
                        let r = await rawCall(port, [`${method} ${target} HTTP/1.1`, 'Host: h.test', 'Origin: http://a.test', 'Access-Control-Request-Method: POST'])
                        return { ...r, headers: { ...r.headers, date: '' } }
                    }))
                    assert.ok(rows[0].status >= 200, `${method} ${target}`)
                    assert.deepEqual(rows[0], rows[1], `${method} ${target}`)
                }
            })
        }

        for (let onlyBody of [false, true]) {
            for (let name of ['content-length', 'chunked']) {
                it(`onlyBody ${onlyBody}, ${name}: it is sent before the body is received, and the connection is closed`, async function() {
                    //rawCall於伺服器關閉連線後才回傳, 逾時即拋錯; 請求要求保留連線
                    let { server, port } = await open({ opt: { onlyBody } })
                    let bytes = []
                    server.events.on('response', (req) => bytes.push(req.raw.req.complete))
                    for (let target of ['/none', 'x://h', '/p/%zz']) {
                        let r = await ask(port, 'POST', target, BODIES[name])
                        assert.equal(`${r.status} ${r.body}`, target === '/none' ? M404 : M400, target)
                        assert.equal(r.headers.connection, 'close', target)
                    }
                    await until(() => bytes.length === 3, 'the response events')
                    assert.deepEqual(bytes, [false, false, false])
                    assert.equal((await call(port, 'POST', '/hit', { body: '{}', headers: { 'content-type': 'application/json' } })).body, 'x')
                })
            }
        }

        it('on HTTP/2 it is sent before the body ends', async function() {
            let { port } = await open({ serverOpt: genH2() })
            let r = await call2(port, 'POST', '/none', { headers: { 'content-length': '52428800' }, body: 'abcde', stay: true, ms: 1000 })
            assert.equal(`${r.status} ${r.body}`, M404)
            assert.equal((await call2(port, 'POST', '/hit', { body: '{}', headers: { 'content-type': 'application/json' } })).body, 'x')
        })

        it('a target that can not be parsed is refused by hapi without receiving the body', async function() {
            let { port } = await open({ serverOpt: genH2() })
            let r = await call2(port, 'POST', 'abc', { headers: { ...SCHEME, 'content-length': '52428800' }, body: 'abcde', stay: true, ms: 1000 })
            assert.equal(r.status, 400)
        })
    })

    describe('where it is registered', function() {

        it('an onRequest registered before it runs first: a URL it rewrites is the one looked up', async function() {
            for (let [from, to, expected] of [['/old', '/hit', 200], ['/hit', '/old', 404]]) {
                let { port } = await open({
                    before: (server) => server.ext('onRequest', (req, h) => {
                        if (req.path === from) {
                            req.setUrl(to)
                        }
                        return h.continue
                    }),
                })
                assert.equal((await call(port, 'POST', from)).status, expected, from)
            }
        })

        it('an onRequest registered after it runs only for the requests it passes', async function() {
            let seen = []
            let { port } = await open({
                after: (server) => server.ext('onRequest', (req, h) => {
                    seen.push(req.path)
                    if (req.path === '/hit') {
                        req.setUrl('/p/1')
                    }
                    return h.continue
                }),
            })
            let statuses = []
            for (let path of ['/none', '/hit', '/none?a=1', '/p/2']) {
                statuses.push((await call(port, 'POST', path)).status)
            }
            assert.deepEqual([statuses, seen], [[404, 200, 404, 200], ['/hit', '/p/2']])
        })

        it('routes registered after it and after the start are found', async function() {
            let { server, port } = await open({ after: (v) => v.route({ method: 'POST', path: '/late1', handler }) })
            assert.equal((await call(port, 'POST', '/late2')).status, 404)
            server.route({ method: 'POST', path: '/late2', handler })
            for (let path of ['/late1', '/late2']) {
                assert.equal((await call(port, 'POST', path)).body, 'x', path)
            }
        })

        it('an onPreResponse that rewrites the 404 error of hapi does not see its reply; with onlyBody it still sees the requests without a body', async function() {
            let rows = []
            for (let opt of [{}, { onlyBody: true }]) {
                let { port } = await open({
                    opt,
                    before: (server) => server.ext('onPreResponse', ({ response }, h) => response.isBoom ? h.response('mine').code(404) : h.continue),
                })
                for (let body of ['no body', 'chunked']) {
                    let r = await ask(port, 'GET', '/none', [[...BODIES[body][0], ...(body === 'chunked' ? [] : ['Connection: close'])], BODIES[body][1]])
                    rows.push(`${r.status} ${r.body}`)
                }
            }
            assert.deepEqual(rows, [M404, M404, '404 mine', M404])
        })

        it('an external gate does not register it: a request that no route has goes on as before', async function() {
            let m = await kit.start({ attach: { external: true }, defs: { method: 'GET', path: '/a', gate: 'login', handler }, after: pass })
            for (let body of Object.values(BODIES)) {
                let r = await ask(m.port, 'POST', '/none', [[...body[0], 'Connection: close'], body[1]])
                assert.equal(`${r.status} ${r.body}`, PASS)
            }
        })

        it('with an external gate: both the routes of the gate and of others work', async function() {
            let m = await kit.start({
                attach: { external: true },
                before: (server) => {
                    server.route({ method: 'POST', path: '/other', handler: () => 'other' })
                    server.ext('onRequest', genExtMiss(server))
                },
                defs: { method: 'POST', path: '/a', gate: 'login', handler },
            })
            let rows = []
            for (let [path, opt] of [['/a', { headers: AUTH }], ['/a', {}], ['/other', {}]]) {
                rows.push((await m.call('POST', path, opt)).status)
            }
            let r = await ask(m.port, 'POST', '/none', BODIES.chunked)
            assert.deepEqual([rows, `${r.status} ${r.body}`, r.headers.connection], [[200, 401, 200], M404, 'close'])
        })
    })

    describe('arguments that are not valid', function() {
        let revoked = () => {
            let { proxy, revoke } = Proxy.revocable({}, {})
            revoke()
            return proxy
        }

        it('server must be a hapi server', function() {
            for (let server of [undefined, null, 5, 'x', {}, [], { match: () => {} }, { ext: () => {} }, { match: 1, ext: () => {} }, revoked()]) {
                throwsWith(() => genExtMiss(server), 'genExtMiss: invalid server: must be a hapi server')
            }
        })

        it('opt.onlyBody must be a boolean, and no other key is accepted', function() {
            let server = kit.newServer()
            for (let onlyBody of [0, 1, '', 'true', NaN, {}, [], () => true]) {
                throwsWith(() => genExtMiss(server, { onlyBody }), 'genExtMiss: invalid opt.onlyBody: must be a boolean')
            }
            throwsWith(() => genExtMiss(server, { onlybody: true }), 'genExtMiss: invalid opt: must only have keys onlyBody')
            for (let opt of [undefined, null, {}, { onlyBody: undefined }, { onlyBody: null }, { onlyBody: false }, { onlyBody: true }]) {
                assert.equal(typeof genExtMiss(server, opt), 'function')
            }
        })

        it('opt must be a plain object', function() {
            let server = kit.newServer()
            for (let opt of [5, 'x', true, [], new Map(), () => {}, revoked()]) {
                throwsWith(() => genExtMiss(server, opt), 'genExtMiss: invalid opt: must be a readable object')
            }
        })
    })
})
