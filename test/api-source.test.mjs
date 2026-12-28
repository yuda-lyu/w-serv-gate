import assert from 'assert/strict'
import { fork } from 'child_process'
import http from 'http'
import http2 from 'http2'
import { fileURLToPath } from 'url'
import util from 'util'
import Boom from '@hapi/boom'
import Hapi from '@hapi/hapi'
import { AUTH, F401, F404, brief, call, call2, fail, rawCall, until, useKit } from './tools/gateKit.mjs'


//規格2.3: Host與Origin; 第4節第1至3步: 未知路徑與CORS預檢


let BAD_HOST = fail(403, 'forbidden host', 'badHost')
let BAD_ORIGIN = fail(403, 'forbidden origin', 'badOrigin')
let F400 = fail(400, 'bad request', 'badRequest')
let HAPI_404 = '404 {"statusCode":404,"error":"Not Found","message":"Not Found"}'
let HAPI_400 = '400 {"statusCode":400,"error":"Bad Request","message":"Invalid URL"}'


describe('api-source', function() {
    let kit = useKit()

    //open, 有GET與POST /a之伺服器; ask(標頭, 方法, 路徑)回傳`狀態碼 失敗代碼 access-control-allow-origin`之文字, 沒有者略去
    let open = async (opt, cfg = {}) => {
        let n = { v: 0 }
        let handler = () => {
            n.v++
            return 'reached'
        }
        let m = await kit.start({ opt, defs: { method: ['GET', 'POST'], path: '/a', gate: 'login', handler }, ...cfg })
        let ask = async (headers = {}, method = 'POST', path = '/a') => {
            let r = await m.call(method, path, { headers: { ...AUTH, ...headers } })
            let code = r.status >= 400 ? JSON.parse(r.body).code : ''
            return [r.status, code, r.headers['access-control-allow-origin']].filter(Boolean).join(' ')
        }
        return { ...m, n, ask }
    }

    describe('Host', function() {

        it('without allowedHosts any single well-formed Host passes', async function() {
            let { ask } = await open({})
            for (let host of ['127.0.0.1', 'any.test', 'any.test:99', '[::1]:80', 'EVIL.test']) {
                assert.equal(await ask({ host }), '200', host)
            }
        })

        it('allowedHosts is compared without port and case', async function() {
            let { ask, n, port } = await open({ allowedHosts: ['My.test:8080', '127.0.0.1', '[::1]'] })
            for (let host of ['my.test', 'MY.TEST:1', '127.0.0.1:80', '[::1]', '[::1]:90']) {
                assert.equal(await ask({ host }), '200', host)
            }
            assert.equal(n.v, 5)
            for (let host of ['evil.test', 'my.test.evil.test', 'xmy.test', 'my.test.', '127.0.0.1.evil.test', '[::2]', '::1', 'my.test:x', 'my.test:123456', 'my.test@evil.test', 'my.test/']) {
                assert.equal(await ask({ host }), '403 badHost', host)
            }
            let r = await call(port, 'POST', '/a', { headers: ['Host', '', 'Authorization', AUTH.authorization] }) //以陣列給標頭, 否則node會自行補上Host
            assert.equal(brief(r), BAD_HOST)
            assert.equal(n.v, 5)
        })

        it('allowedHosts is normalized, so any way to write an address matches what clients send', async function() {
            let { ask } = await open({ allowedHosts: ['[0:0:0:0:0:0:0:2]', '[::FFFF:7f00:1]:80', '127.1', 'MY.test'] })
            for (let host of ['[::2]', '[::2]:81', '[0:0:0:0:0:0:0:2]', '[0::2]:9', '[::ffff:7f00:1]', '[::ffff:127.0.0.1]', '127.0.0.1', 'my.TEST']) {
                assert.equal(await ask({ host }), '200', host)
            }
            for (let host of ['[::3]', '[:::::]', '127.1', '127.0.0.2']) { //主機名稱與IPv4以文字比對, 用戶端送出者已是標準寫法
                assert.equal(await ask({ host }), '403 badHost', host)
            }
        })

        it('a refused Host is also refused without a token, on unknown paths and on preflight', async function() {
            let m = await open({ allowedHosts: ['my.test'], allowedOrigins: '*' })
            assert.equal(brief(await m.call('GET', '/a', { headers: { host: 'evil.test' } })), BAD_HOST)
            assert.equal(await m.ask({ host: 'evil.test' }, 'GET', '/nope'), '403 badHost')
            assert.equal(await m.ask({ 'host': 'evil.test', 'origin': 'https://a.b', 'access-control-request-method': 'POST' }, 'OPTIONS'), '403 badHost')
        })

        it('a malformed Host, which hapi refuses first, answers badHost with or without allowedHosts', async function() {
            for (let opt of [{}, { allowedHosts: ['my.test'] }]) {
                let m = await open(opt)
                for (let host of ['ev il', 'a:b:c', 'a/b', '[::1']) {
                    assert.equal(await m.ask({ host }), '403 badHost', host)
                }
                assert.equal(m.n.v, 0)
                assert.deepEqual(m.results[0], { gate: null, kind: 'badHost', status: 403 })
            }
        })

        it('a Host that hapi accepts but can never be listed is refused only when allowedHosts is given', async function() {
            let a = await open({})
            let b = await open({ allowedHosts: ['my.test'] })
            for (let host of ['a!b.test', 'a%20b']) {
                assert.equal(await a.ask({ host }), '200', host)
                assert.equal(await a.ask({ host }, 'GET', '/nope'), '404 notFound', host)
                assert.equal(await b.ask({ host }), '403 badHost', host)
            }
        })

        it('a url that hapi refuses is badRequest, not badHost', async function() {
            let m = await open({ allowedHosts: ['127.0.0.1'] })
            assert.equal(await m.ask({}, 'GET', 'http://a:99999/'), '400 badRequest') //完整網址形式之請求目標, 埠超出範圍
        })

        describe('a request line with a whole url', function() {
            let auth = `Authorization: ${AUTH.authorization}`
            let ORIGIN = 'https://a.b'
            let modes = { 'a self-built server': undefined, 'an external server': { external: true } }

            //openTwo, /a不限主機, /v只在vhost admin.test
            let openTwo = async (opt, attach) => {
                let n = { v: 0 }
                let handler = (req) => {
                    n.v++
                    return req.info.hostname
                }
                let m = await kit.start({ opt, attach, defs: [{ method: 'GET', path: '/a', gate: 'login', handler }, { method: 'GET', path: '/v', vhost: 'admin.test', gate: 'login', handler }] })
                return { ...m, n, ask: async (...lines) => brief(await rawCall(m.port, [...lines, auth])) }
            }

            for (let [mode, attach] of Object.entries(modes)) {
                it(`${mode}: its host must be the one of the Host header, with or without allowedHosts`, async function() {
                    for (let opt of [{}, { allowedHosts: ['my.test'] }]) {
                        let m = await openTwo(opt, attach)
                        assert.equal(await m.ask('GET http://evil.test/a HTTP/1.1', 'Host: my.test'), BAD_HOST)
                        assert.equal(await m.ask('GET http://admin.test/v HTTP/1.1', 'Host: my.test'), BAD_HOST)
                        assert.equal(await m.ask('GET http://my.test/a HTTP/1.1', 'Host: evil.test'), BAD_HOST)
                        assert.equal(await m.ask('GET http://my.test/a HTTP/1.0'), BAD_HOST) //沒有Host
                        assert.equal(await m.ask('GET http://my.test.evil.test/a HTTP/1.1', 'Host: my.test'), BAD_HOST)
                        assert.equal(await m.ask('GET ftp://evil.test/a HTTP/1.1', 'Host: my.test'), BAD_HOST)
                        assert.equal(m.n.v, 0)
                    }
                })

                it(`${mode}: the same host in another case or with another port passes`, async function() {
                    let m = await openTwo({ allowedHosts: ['my.test', 'admin.test', '[::1]'] }, attach)
                    assert.equal(await m.ask('GET http://my.test/a HTTP/1.1', 'Host: my.test'), '200 my.test')
                    assert.equal(await m.ask('GET http://MY.test:81/a HTTP/1.1', 'Host: my.TEST:82'), '200 my.test')
                    assert.equal(await m.ask('GET https://my.test/a HTTP/1.1', 'Host: my.test'), '200 my.test')
                    assert.equal(await m.ask('GET http://admin.test/v HTTP/1.1', 'Host: admin.test'), '200 admin.test')
                    assert.equal(await m.ask('GET http://[0:0::1]:9/a HTTP/1.1', 'Host: [::1]'), '200 [::1]')
                    assert.equal(m.n.v, 5)
                })
            }

            it('preflight with a different host is refused', async function() {
                let m = await openTwo({ allowedOrigins: [ORIGIN] })
                let lines = [`Origin: ${ORIGIN}`, 'Access-Control-Request-Method: GET']
                assert.equal(await m.ask('OPTIONS http://admin.test/v HTTP/1.1', 'Host: my.test', ...lines), BAD_HOST)
                assert.equal((await rawCall(m.port, ['OPTIONS http://admin.test/v HTTP/1.1', 'Host: admin.test', ...lines])).status, 200)
            })

            it('one that can not be parsed, and OPTIONS *, are left to hapi: badRequest', async function() {
                for (let opt of [{}, { allowedHosts: ['my.test'] }]) {
                    let m = await openTwo(opt)
                    assert.equal(await m.ask('GET http://my.test:99999/a HTTP/1.1', 'Host: my.test'), F400)
                    assert.equal(await m.ask('OPTIONS * HTTP/1.1', 'Host: my.test'), F400)
                }
            })
        })

        it('a 400 that is not about Host is badRequest, also with an empty port in Host and without Host', async function() {
            let query = {
                parser: (v) => {
                    if ('bad' in v) {
                        throw new Error('x')
                    }
                    return v
                },
            }
            let m = await kit.start({ serverOpt: { query }, defs: { method: 'GET', path: '/p/{id}', gate: 'public', handler: () => 'x' } })
            let targets = ['http://a:99999/', '/p/%zz', '/p/1?bad=1', '*']
            for (let target of targets) {
                for (let lines of [[`GET ${target} HTTP/1.1`, 'Host: a'], [`GET ${target} HTTP/1.1`, 'Host: a:'], [`GET ${target} HTTP/1.0`]]) {
                    assert.equal(brief(await rawCall(m.port, lines)), F400, lines.join(' '))
                }
            }
            assert.equal(brief(await rawCall(m.port, ['GET /p/1 HTTP/1.1', 'Host: a:'])), '200 x')
            assert.equal(brief(await rawCall(m.port, ['GET /p/1 HTTP/1.1', 'Host: ev il'])), BAD_HOST) //對照: 由hapi於任何擴充點之前擋下者仍為badHost
            assert.deepEqual(m.results.map((v) => v.kind), [...Array(12).fill('badRequest'), '', 'badHost'])
        })

        it('more than one Host header is refused with or without allowedHosts', async function() {
            for (let opt of [{}, { allowedHosts: ['a.test'] }]) {
                let m = await open(opt)
                let headers = ['Host', 'a.test', 'host', 'b.test', 'Authorization', AUTH.authorization]
                assert.equal(brief(await m.call('GET', '/a', { headers })), BAD_HOST)
                headers[3] = 'a.test'
                assert.equal(brief(await m.call('GET', '/a', { headers })), BAD_HOST)
                assert.equal(m.n.v, 0)
            }
        })

        it('server.inject is checked by its url or host header', async function() {
            let m = await kit.start({ opt: { allowedHosts: ['my.test'] }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' }, noStart: true })
            await m.server.initialize()
            let ask = async (url, headers) => (await m.server.inject({ url, headers: { ...AUTH, ...headers } })).statusCode
            assert.deepEqual([await ask('http://my.test/a'), await ask('http://evil.test/a'), await ask('/a', { host: 'my.test' })], [200, 403, 200])
        })

    })

    describe('a proxy in front of the server', function() {

        //openProxy, 本機代理: rewrite改寫轉送之標頭
        let proxies = []
        let openProxy = async (port, rewrite) => {
            let proxy = http.createServer((req, res) => {
                let up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: rewrite(req.headers), agent: false }, (r) => {
                    res.writeHead(r.statusCode, r.headers)
                    r.pipe(res)
                })
                req.pipe(up)
            })
            proxies.push(proxy)
            await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
            return proxy.address().port
        }
        afterEach(async function() {
            for (let proxy of proxies.splice(0)) {
                proxy.closeAllConnections()
                await new Promise((resolve) => proxy.close(resolve))
            }
        })

        it('that keeps Host: the public name must be listed, and self matches the public origin', async function() {
            let m = await open({ allowedHosts: ['site.test'], allowedOrigins: ['self'] })
            let port = await openProxy(m.port, (h) => h)
            let ask = async (headers) => brief(await call(port, 'POST', '/a', { headers: { ...AUTH, ...headers } }))
            assert.equal(await ask({ host: 'site.test', origin: 'https://site.test' }), '200 reached')
            assert.equal(await ask({ host: 'evil.test', origin: 'https://evil.test' }), BAD_HOST)
            assert.equal(await ask({ host: 'site.test', origin: 'https://evil.test' }), BAD_ORIGIN)
        })

        it('that rewrites Host: the upstream name must be listed, self does not match and the origin has to be listed', async function() {
            let rewrite = (h) => ({ ...h, host: 'inner.test:3000' })
            let m = await open({ allowedHosts: ['inner.test'], allowedOrigins: ['self'] })
            let port = await openProxy(m.port, rewrite)
            let headers = { ...AUTH, host: 'site.test', origin: 'https://site.test' }
            assert.equal(brief(await call(port, 'POST', '/a', { headers })), BAD_ORIGIN)
            assert.equal(brief(await call(port, 'POST', '/a', { headers: AUTH })), '200 reached')

            m = await open({ allowedHosts: ['inner.test'], allowedOrigins: ['https://site.test'] })
            port = await openProxy(m.port, rewrite)
            assert.equal(brief(await call(port, 'POST', '/a', { headers })), '200 reached')

            m = await open({ allowedHosts: ['site.test'] })
            port = await openProxy(m.port, rewrite)
            assert.equal(brief(await call(port, 'POST', '/a', { headers: { ...AUTH, host: 'site.test' } })), BAD_HOST)
        })

    })

    describe('Origin on a self-built server', function() {

        it('requests without Origin always pass', async function() {
            for (let allowedOrigins of [undefined, [], ['https://a.b'], '*']) {
                let m = await open({ allowedOrigins })
                assert.equal(await m.ask(), '200')
            }
        })

        it('not given and [] refuse any Origin, also the one of the server itself', async function() {
            for (let allowedOrigins of [undefined, []]) {
                let m = await open({ allowedOrigins })
                for (let origin of [`http://127.0.0.1:${m.port}`, 'https://a.b', 'null', '']) {
                    assert.equal(await m.ask({ origin }), '403 badOrigin', origin)
                }
                assert.equal(m.n.v, 0)
            }
        })

        it('a list allows only its members and answers with CORS headers', async function() {
            let m = await open({ allowedOrigins: ['https://a.b', 'http://c.d:8080'] })
            assert.equal(await m.ask({ origin: 'https://a.b' }), '200 https://a.b')
            assert.equal(await m.ask({ origin: 'http://c.d:8080' }), '200 http://c.d:8080')
            for (let origin of ['http://a.b', 'https://a.b:444', 'https://a.b.evil.test', 'https://A.B', 'https://a.b/', 'null', 'self', '*', 'https://a.b, https://evil.test']) {
                assert.equal(await m.ask({ origin }), '403 badOrigin', origin)
            }
            assert.equal(m.n.v, 2)
        })

        it('* allows every Origin and answers with the Origin of the request', async function() {
            let m = await open({ allowedOrigins: '*' })
            assert.equal(await m.ask({ origin: 'https://any.test' }), '200 https://any.test')
            assert.equal(await m.ask({ origin: 'null' }), '200 null')
        })

        it('self compares the host and port of Origin with Host, not http or https', async function() {
            let m = await open({ allowedHosts: ['my.test', '127.0.0.1', '[::1]'], allowedOrigins: ['self'] })
            let goods = [['my.test', 'https://my.test'], ['my.test', 'http://my.test'], ['my.test:81', 'https://my.test:81'], ['my.test:443', 'https://my.test'], ['my.test:80', 'http://my.test'], ['MY.test', 'https://my.test'], ['[::1]:81', 'http://[::1]:81'], [`127.0.0.1:${m.port}`, `http://127.0.0.1:${m.port}`]]
            for (let [host, origin] of goods) {
                assert.equal(await m.ask({ host, origin }), '200', `${host} ${origin}`)
            }
            let n = m.n.v
            let bads = [['my.test', 'https://my.test:9'], ['my.test:81', 'https://my.test'], ['my.test:80', 'https://my.test'], ['my.test:443', 'http://my.test'], ['my.test', 'https://evil.test'], ['my.test', 'null'], ['my.test', 'self'], ['my.test', 'https://my.test/x'], ['my.test:99999', 'https://my.test:99999'], ['my.test:99999', 'https://my.test']]
            for (let [host, origin] of bads) {
                assert.equal(await m.ask({ host, origin }), '403 badOrigin', `${host} ${origin}`)
            }
            assert.equal(m.n.v, n)
        })

        it('self does not accept a foreign domain that resolves to this server', async function() {
            let m = await open({ allowedHosts: ['127.0.0.1'], allowedOrigins: ['self'] })
            assert.equal(await m.ask({ host: `evil.test:${m.port}`, origin: `http://evil.test:${m.port}` }), '403 badHost')
        })

        it('self together with listed origins', async function() {
            let m = await open({ allowedHosts: ['my.test'], allowedOrigins: ['self', 'https://a.b'] })
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://a.b' }), '200 https://a.b')
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://my.test' }), '200')
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://c.d' }), '403 badOrigin')
        })

        it('changing the given arrays later has no effect', async function() {
            let allowedHosts = ['my.test']
            let allowedOrigins = ['https://a.b']
            let m = await open({ allowedHosts, allowedOrigins })
            allowedHosts.push('evil.test')
            allowedOrigins.push('https://evil.test')
            assert.equal(await m.ask({ host: 'evil.test' }), '403 badHost')
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://evil.test' }), '403 badOrigin')
        })

        it('a failure of an allowed origin has CORS headers, so the page can read it', async function() {
            let m = await open({ allowedOrigins: ['https://a.b'] })
            let r = await m.call('POST', '/a', { headers: { origin: 'https://a.b' } })
            assert.equal(brief(r), F401)
            assert.equal(r.headers['access-control-allow-origin'], 'https://a.b')
        })

    })

    describe('unknown paths and preflight', function() {
        let preflight = { 'origin': 'https://a.b', 'access-control-request-method': 'POST' }

        it('an unknown path and a method that is not registered answer 404 in the shape of the gate', async function() {
            let m = await open({})
            assert.equal(brief(await m.call('GET', '/nope')), F404)
            assert.equal(brief(await m.call('DELETE', '/a', { headers: AUTH })), F404)
            assert.equal(brief(await m.call('OPTIONS', '/a')), F404)
            assert.deepEqual(m.results, Array(3).fill({ gate: null, kind: 'notFound', status: 404 }))
            assert.deepEqual(kit.logs, [])
        })

        it('404 has CORS headers only for allowed origins', async function() {
            let m = await open({ allowedOrigins: ['https://a.b'] })
            let r = await m.call('GET', '/nope', { headers: { origin: 'https://a.b' } })
            assert.deepEqual([brief(r), r.headers['access-control-allow-origin'], r.headers.vary], [F404, 'https://a.b', 'origin'])
            assert.equal(await m.ask({ origin: 'https://c.d' }, 'GET', '/nope'), '403 badOrigin')
            r = await m.call('GET', '/nope')
            assert.equal(r.headers['access-control-allow-origin'], undefined)
            m = await open({ allowedOrigins: '*' })
            assert.equal(await m.ask({ origin: 'https://c.d' }, 'GET', '/nope'), '404 notFound https://c.d')
            r = await m.call('GET', '/nope')
            assert.deepEqual([brief(r), r.headers['access-control-allow-origin'], r.headers.vary], [F404, undefined, undefined])
            m = await open({ allowedHosts: ['my.test'], allowedOrigins: ['self'] })
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://my.test' }, 'GET', '/nope'), '404 notFound')
        })

        it('preflight of an allowed origin succeeds without a token and does not run the handler', async function() {
            let m = await open({ allowedOrigins: ['https://a.b'] })
            let r = await m.call('OPTIONS', '/a', { headers: { ...preflight, 'access-control-request-headers': 'authorization,content-type' } })
            assert.equal(r.status, 200)
            assert.equal(r.headers['access-control-allow-origin'], 'https://a.b')
            assert.match(r.headers['access-control-allow-headers'], /Authorization/)
            assert.match(r.headers['access-control-allow-headers'], /Content-Type/)
            assert.equal(m.n.v, 0)
        })

        it('preflight of another origin answers 403', async function() {
            let m = await open({ allowedOrigins: ['https://a.b'] })
            assert.equal(await m.ask({ ...preflight, origin: 'https://c.d' }, 'OPTIONS'), '403 badOrigin')
            m = await open({})
            assert.equal(await m.ask(preflight, 'OPTIONS'), '403 badOrigin')
        })

        it('a preflight that hapi does not accept has the CORS header and the shape of the gate', async function() {
            let m = await open({ allowedOrigins: ['https://a.b'] })
            assert.equal(await m.ask({ ...preflight, 'access-control-request-method': 'PATCH' }, 'OPTIONS'), '404 notFound https://a.b')
            assert.equal(await m.ask(preflight, 'OPTIONS', '/nope'), '404 notFound https://a.b')
        })

        it('a preflight whose path can not be decoded is badRequest as with other methods, and its path is not logged', async function() {
            let seen = []
            let defs = { method: 'POST', path: '/items/{id}', gate: 'login', handler: () => 'x' }
            let m = await kit.start({ opt: { allowedOrigins: ['https://a.b'], funLog: (...args) => seen.push(args) }, defs })
            for (let [method, reason, code] of [['OPTIONS', 'the path can not be decoded', 'badPath'], ['POST', 'thrown', 'thrown']]) {
                m.results.length = 0
                seen.length = 0
                let r = await m.call(method, '/items/mark5f1c%', { headers: preflight })
                assert.deepEqual([brief(r), r.headers['access-control-allow-origin']], [F400, 'https://a.b'], method)
                assert.deepEqual([m.results, seen.map((v) => [v[1].kind, v[1].reason, v[1].reasonCode, v[1].status])], [[{ gate: null, kind: 'badRequest', status: 400 }], [['badRequest', reason, code, 400]]], method)
                assert.equal(util.inspect(seen, { showHidden: true, depth: null }).includes('mark5f1c'), false, method)
            }
            m = await kit.start({ opt: { allowedOrigins: ['https://a.b'] }, defs })
            assert.equal((await m.call('OPTIONS', '/items/%', { headers: preflight })).status, 400)
            assert.equal((await m.call('OPTIONS', '/items/%20', { headers: preflight })).status, 200)
            assert.deepEqual(kit.logs, [])
        })

        it('an own extension that throws on a preflight is still handlerError, and what it throws on purpose is kept', async function() {
            let toss = null
            let m = await kit.start({
                opt: { allowedOrigins: ['https://a.b'] },
                after: (server) => server.ext('onRequest', () => { //預檢只經過onRequest與onPreResponse
                    throw toss
                }),
                defs: { method: 'POST', path: '/items/{id}', gate: 'login', handler: () => 'x' },
            })
            for (let [path, err, status, code] of [
                ['/items/1', new Error('x'), 500, 'handlerError'],
                ['/items/%20', new Error('x'), 500, 'handlerError'], //路徑可解碼
                ['/items/%', Boom.forbidden(), 403, 'forbidden'], //自己所定之狀態碼不改
            ]) {
                toss = err
                m.results.length = 0
                let r = await m.call('OPTIONS', path, { headers: preflight })
                assert.deepEqual([r.status, JSON.parse(r.body).code, m.results], [status, code, [{ gate: null, kind: code, status }]], path)
            }
            assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason]), [['handlerError', 'thrown'], ['handlerError', 'thrown']])
        })

        it('a custom token header is allowed in preflight, together with additionalHeaders of the route', async function() {
            let options = { cors: { additionalHeaders: ['X-Mine'], maxAge: 600, credentials: true } }
            let m = await kit.start({ opt: { tokenHeader: 'X-Api-Token', allowedOrigins: ['https://a.b'] }, defs: { method: 'POST', path: '/a', gate: 'login', options, handler: () => 'x' } })
            let r = await m.call('OPTIONS', '/a', { headers: { ...preflight, 'access-control-request-headers': 'x-api-token,x-mine' } })
            assert.deepEqual([r.status, r.headers['access-control-max-age'], r.headers['access-control-allow-credentials']], [200, '600', 'true'])
            assert.match(r.headers['access-control-allow-headers'], /x-api-token/)
            assert.match(r.headers['access-control-allow-headers'], /X-Mine/)
        })

        it('additionalHeaders comes from the route, else from the server, and the token header is added to it', async function() {
            let ask = async (cors, options) => {
                let m = await kit.start({
                    serverOpt: { routes: { cors } },
                    opt: { tokenHeader: 'X-Api-Token', allowedOrigins: ['https://a.b'] },
                    defs: { method: 'POST', path: '/a', gate: 'login', options, handler: () => 'x' },
                })
                let r = await m.call('OPTIONS', '/a', { headers: preflight })
                return r.headers['access-control-allow-headers'].split(',').filter((v) => /^x-/i.test(v))
            }
            let cors = { additionalHeaders: ['X-Server'] }
            assert.deepEqual(await ask(cors, undefined), ['X-Server', 'x-api-token'])
            assert.deepEqual(await ask(cors, { cors: { maxAge: 5 } }), ['X-Server', 'x-api-token'])
            assert.deepEqual(await ask(cors, { cors: { additionalHeaders: ['X-Mine'] } }), ['X-Mine', 'x-api-token'])
            for (let base of [true, false, { maxAge: 5 }]) {
                assert.deepEqual(await ask(base, undefined), ['x-api-token'])
                assert.deepEqual(await ask(base, { cors: { additionalHeaders: ['X-Mine'] } }), ['X-Mine', 'x-api-token'])
            }
        })

        it('cors options without allowed origins do not turn CORS on', async function() {
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'public', options: { cors: { maxAge: 5 } }, handler: () => 'x' } })
            let r = await m.call('GET', '/a')
            assert.deepEqual([r.status, r.headers['access-control-allow-origin'], r.headers['access-control-max-age']], [200, undefined, undefined])
            assert.equal(m.server.table()[0].settings.cors, false)
        })

    })

    describe('origins of an app that has its own scheme', function() {
        let APPS = ['app://main', 'capacitor://localhost:8100']

        it('a listed one is allowed on routes, unknown paths and preflight, with CORS headers', async function() {
            for (let attach of [undefined, { external: true }]) {
                let m = await kit.start({ attach, opt: { allowedOrigins: [...APPS, 'https://a.b'], funLog: () => {} }, defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' } })
                for (let origin of APPS) {
                    let ask = async (method, path, headers) => {
                        let r = await m.call(method, path, { headers: { ...AUTH, origin, ...headers } })
                        return [r.status, r.headers['access-control-allow-origin']]
                    }
                    assert.deepEqual(await ask('POST', '/a'), [200, origin])
                    assert.deepEqual(await ask('OPTIONS', '/a', { 'access-control-request-method': 'POST' }), [200, origin])
                    assert.deepEqual(await ask('POST', '/nope'), [404, attach === undefined ? origin : undefined])
                }
            }
        })

        it('others are still refused, null too', async function() {
            for (let allowedOrigins of [APPS, [], ['self', ...APPS]]) {
                let m = await kit.start({ opt: { allowedOrigins, allowedHosts: ['127.0.0.1', 'main'] }, defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' } })
                for (let origin of ['null', 'self', 'app://other', 'app://main/', 'app://main:80', 'APP://main', 'app://', 'capacitor://localhost', 'file://', '', 'https://main']) {
                    let r = await m.call('POST', '/a', { headers: { ...AUTH, origin } })
                    assert.deepEqual([brief(r), r.headers['access-control-allow-origin']], [fail(403, 'forbidden origin', 'badOrigin'), undefined], `${allowedOrigins} ${origin}`)
                }
            }
            //'self'只比對http與https之網頁: 自訂協定之主機與Host相同者不算同源
            let m = await kit.start({ opt: { allowedOrigins: ['self'], allowedHosts: ['main'] }, defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' } })
            assert.equal((await m.call('POST', '/a', { headers: { ...AUTH, host: 'main', origin: 'app://main' } })).status, 403)
            assert.equal((await m.call('POST', '/a', { headers: { ...AUTH, host: 'main', origin: 'http://main' } })).status, 200)
        })

    })

    describe('a self-built server whose own routes.cors has credentials', function() {
        let NAMES = ['access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers']
        let GOOD = 'https://a.b'
        let ask = async (cors, allowedOrigins, method, path, headers) => {
            let m = await kit.start({ serverOpt: { routes: { cors } }, opt: { allowedOrigins, allowedHosts: ['127.0.0.1'] }, defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' } })
            let r = await m.call(method, path, { headers: { origin: GOOD, ...headers } })
            return [r.status, ...NAMES.map((k) => r.headers[k])]
        }

        it('an unknown path and a refused preflight have the same CORS headers as a route', async function() {
            for (let more of [{}, { additionalExposedHeaders: ['x-a', 'x-b'] }, { exposedHeaders: ['x-c'] }, { exposedHeaders: [] }]) {
                let cors = { credentials: true, ...more }
                for (let origins of [[GOOD], '*']) {
                    let [status, ...route] = await ask(cors, origins, 'POST', '/a')
                    assert.deepEqual([status, ...route.slice(0, 2)], [401, GOOD, 'true'])
                    assert.equal(typeof route[2], more.exposedHeaders?.length === 0 ? 'undefined' : 'string') //清單為空時hapi不送此標頭
                    assert.deepEqual(await ask(cors, origins, 'GET', '/nope'), [404, ...route])
                    assert.deepEqual(await ask(cors, origins, 'OPTIONS', '/nope', { 'access-control-request-method': 'POST' }), [404, ...route])
                }
            }
        })

        it('a refused origin has none of them, and without credentials only the allowed origin is given', async function() {
            assert.deepEqual(await ask({ credentials: true }, ['https://c.d'], 'GET', '/nope'), [403, undefined, undefined, undefined])
            assert.deepEqual(await ask({ credentials: true }, undefined, 'GET', '/nope'), [403, undefined, undefined, undefined])
            for (let cors of [false, true, { credentials: false }, { maxAge: 5 }]) {
                assert.deepEqual(await ask(cors, [GOOD], 'GET', '/nope'), [404, GOOD, undefined, undefined])
            }
        })

    })

    describe('a self-built server whose own routes.cors is set', function() {
        //伺服器層之CORS供selfGuarded之路由使用; 被關卡拒絕之來源不得因此讀得到失敗內容
        let NAMES = ['access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers']
        let GOOD = 'https://a.b'
        let own = { method: 'POST', path: '/own', handler: () => 'own' }
        let corses = {
            'true': true,
            'every origin with credentials': { origin: ['*'], credentials: true, additionalExposedHeaders: ['x-a'] },
            'the refused origin itself': { origin: ['https://evil.test', GOOD], credentials: true },
        }
        for (let [name, cors] of Object.entries(corses)) {
            it(`${name}: a refused origin gets no CORS headers, an allowed one still does`, async function() {
                for (let allowedOrigins of [undefined, [GOOD]]) {
                    let m = await kit.start({
                        serverOpt: { routes: { cors } },
                        opt: { allowedOrigins },
                        attach: { selfGuarded: [{ method: 'POST', path: '/own' }] },
                        before: (s) => s.route(own),
                        defs: { method: 'POST', path: '/a', gate: 'login', handler: () => 'x' },
                    })
                    m.server.route({ ...own, path: '/late' })
                    let auth = `Authorization: ${AUTH.authorization}`
                    let ask = async (first, origin, ...lines) => {
                        let r = await rawCall(m.port, [first, `Origin: ${origin}`, auth, 'Content-Length: 0', ...lines])
                        return [r.status, ...NAMES.map((k) => r.headers[k])]
                    }
                    let bad = 'https://evil.test'
                    let none = [undefined, undefined, undefined]
                    let method = 'Access-Control-Request-Method: POST'
                    for (let path of ['/a', '/own', '/late', '/nope', '/%zz']) {
                        assert.deepEqual(await ask(`POST ${path} HTTP/1.1`, bad, 'Host: a'), [403, ...none], path)
                    }
                    assert.deepEqual(await ask('OPTIONS /a HTTP/1.1', bad, 'Host: a', method), [403, ...none])
                    assert.deepEqual(await ask('OPTIONS /own HTTP/1.1', bad, 'Host: a', method), [403, ...none])
                    assert.deepEqual(await ask('POST /a HTTP/1.1', bad, 'Host: a', 'Host: b'), [403, ...none])
                    assert.deepEqual(await ask('POST /a HTTP/1.1', bad, 'Host: ev il'), [403, ...none])

                    let isGiven = allowedOrigins !== undefined
                    let status = isGiven ? [200, 404, 403] : [403, 403, 403]
                    assert.equal((await ask('POST /own HTTP/1.1', GOOD, 'Host: a'))[0], status[0])
                    assert.deepEqual((await ask('POST /nope HTTP/1.1', GOOD, 'Host: a')).slice(0, 2), [status[1], isGiven ? GOOD : undefined])
                    assert.equal((await ask('POST /late HTTP/1.1', GOOD, 'Host: a'))[0], status[2])
                    if (isGiven) {
                        assert.deepEqual((await ask('POST /a HTTP/1.1', GOOD, 'Host: a')).slice(0, 2), [200, GOOD])
                        assert.deepEqual((await ask('POST /own HTTP/1.1', GOOD, 'Host: a')).slice(0, 2), [200, GOOD]) //selfGuarded之CORS標頭由伺服器層決定
                    }
                }
            })
        }

    })

    describe('an external server', function() {
        let attach = { external: true }

        it('cors options of a route do not turn CORS on when the server has none', async function() {
            for (let cors of [{ maxAge: 600 }, { credentials: true }, { additionalHeaders: ['x-a'] }]) {
                for (let base of [undefined, false]) {
                    let m = await kit.start({ attach, serverOpt: { routes: { cors: base } }, defs: { method: 'GET', path: '/a', gate: 'login', options: { cors }, handler: () => 'x' } })
                    let r = await m.call('GET', '/a', { headers: { ...AUTH, origin: 'https://a.b' } })
                    assert.deepEqual([brief(r), r.headers['access-control-allow-origin'], r.headers['access-control-allow-credentials']], ['200 x', undefined, undefined])
                    r = await m.call('OPTIONS', '/a', { headers: { 'origin': 'https://a.b', 'access-control-request-method': 'GET' } })
                    assert.deepEqual([r.status, r.headers['access-control-allow-origin']], [404, undefined])
                }
            }
        })

        it('Origin and CORS of the server are left alone when allowedOrigins is not given', async function() {
            let m = await open({}, { attach, serverOpt: { routes: { cors: { origin: ['https://a.b'] } } } })
            assert.equal(await m.ask({ origin: 'https://a.b' }), '200 https://a.b')
            assert.equal(await m.ask({ origin: 'https://c.d' }), '200')
            m = await open({}, { attach })
            assert.equal(await m.ask({ origin: 'https://c.d' }), '200')
        })

        it('options.cors of a route is added to the CORS of the server when allowedOrigins is not given', async function() {
            let m = await kit.start({
                attach,
                serverOpt: { routes: { cors: { origin: ['https://a.b'] } } },
                defs: { method: 'GET', path: '/a', gate: 'login', options: { cors: { maxAge: 600 } }, handler: () => 'x' }
            })
            let r = await m.call('OPTIONS', '/a', { headers: { 'origin': 'https://a.b', 'access-control-request-method': 'GET' } })
            assert.deepEqual([r.headers['access-control-allow-origin'], r.headers['access-control-max-age']], ['https://a.b', '600'])
        })

        it('Host and Origin are checked only on the routes of the gate', async function() {
            let after = (s) => s.route({ method: 'GET', path: '/theirs', handler: () => 'theirs' })
            let m = await open({ allowedHosts: ['my.test'], allowedOrigins: ['https://a.b'] }, { attach, after })
            assert.equal(await m.ask({ host: 'evil.test' }), '403 badHost')
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://c.d' }), '403 badOrigin')
            assert.equal(await m.ask({ host: 'my.test', origin: 'https://a.b' }), '200 https://a.b')
            assert.equal(brief(await m.call('GET', '/theirs', { headers: { host: 'evil.test', origin: 'https://c.d' } })), '200 theirs')
            assert.equal(brief(await m.call('GET', '/nope', { headers: { host: 'evil.test' } })), HAPI_404)
        })

        it('[] refuses any Origin on the routes of the gate', async function() {
            let m = await open({ allowedOrigins: [] }, { attach })
            assert.equal(await m.ask({ origin: 'https://c.d' }), '403 badOrigin')
            assert.equal(await m.ask(), '200')
        })

        it('a repeated Host is refused; a malformed one keeps the reply of hapi', async function() {
            let m = await open({}, { attach })
            assert.equal(brief(await m.call('GET', '/a', { headers: ['Host', 'a', 'Host', 'b', 'Authorization', AUTH.authorization] })), BAD_HOST)
            let r = await m.call('GET', '/a', { headers: { ...AUTH, host: 'ev il' } })
            assert.match(brief(r), /^400 \{"statusCode":400,"error":"Bad Request"/)
            assert.equal(m.n.v, 0)
        })

    })

    describe('HTTP/2', function() {

        //ask2, 以HTTP/2送出一個請求
        let ask2 = (port, headers) => new Promise((resolve, reject) => {
            let client = http2.connect(`http://127.0.0.1:${port}`)
            client.on('error', reject)
            let req = client.request({ ':path': '/a', ...AUTH, ...headers })
            let status
            let text = ''
            req.on('response', (h) => {
                status = h[':status']
            })
            req.on('data', (d) => {
                text += d
            })
            req.on('end', () => {
                client.close()
                resolve(`${status} ${text}`)
            })
            req.on('error', reject)
            req.end()
        })

        it(':authority is compared when there is no Host header', async function() {
            let m = await kit.start({
                serverOpt: { listener: http2.createServer(), tls: false },
                opt: { allowedHosts: ['127.0.0.1', 'my.test'], allowedOrigins: ['self'] },
                defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' },
            })
            assert.equal(await ask2(m.port, {}), '200 x')
            assert.equal(await ask2(m.port, { ':authority': 'evil.test' }), BAD_HOST)
            assert.equal(await ask2(m.port, { ':authority': 'my.test:81', 'origin': 'https://my.test:81' }), '200 x')
            assert.equal(await ask2(m.port, { ':authority': 'my.test:81', 'origin': 'https://evil.test' }), BAD_ORIGIN)
            assert.equal(await ask2(m.port, { ':authority': 'my.test', 'host': 'evil.test' }), BAD_HOST)
        })

    })

    describe('a request target without a path', function() {
        //不屬任何路由, 由關卡回400; 伺服器放在子行程內, 其後之正常請求須照常
        let children = []

        let open = async (mode, isH2 = false) => {
            let tool = fileURLToPath(new URL('./tools/targetServer.mjs', import.meta.url))
            let child = fork(tool, [JSON.stringify({ mode, isH2 })], { silent: true, windowsHide: true })
            let m = { child, logs: [], results: [], port: null, text: '' }
            children.push(child)
            child.stderr.on('data', (d) => {
                m.text += d
            })
            child.on('message', ({ port, log, results }) => {
                m.port = port || m.port
                if (log) {
                    m.logs.push(log)
                }
                if (results) {
                    m.results.push(results.map((v) => `${v.kind}/${v.status}`))
                }
            })
            await until(() => m.port !== null || child.exitCode !== null, 'the server', 30000) //行程之啟動時間隨全機負載而異
            assert.equal(child.exitCode, null, m.text)

            //ask, 送出一個請求, 回傳[回覆, 紀錄, 各關卡之resultOf]
            m.ask = async (send) => {
                m.logs.length = 0
                m.results.length = 0
                let r = await send(m.port).catch((err) => ({ status: err.code || err.message }))
                await until(() => m.results.length > 0 || child.exitCode !== null, 'the result')
                assert.equal(child.exitCode, null, 'the server goes on')
                return [brief(r), m.logs.slice(), m.results.slice()]
            }
            return m
        }

        afterEach(async () => {
            for (let child of children) {
                child.kill()
                await until(() => child.exitCode !== null || child.signalCode !== null, 'the end of the server')
            }
            children.length = 0
        })

        let reason = 'the request target has no path'
        let logOf = (tag) => [tag, 'badRequest', reason, 400, '(no route)']
        let raw = (method, target) => (port) => rawCall(port, [`${method} ${target} HTTP/1.1`, 'Host: h.test'])
        let methods = ['GET', 'HEAD', 'POST', 'PUT', 'OPTIONS']
        let targets = ['x://h.test', 'x://h.test?a=1']
        let bad = ['badRequest/400']

        //各種掛載方式: 紀錄之關卡與各關卡之resultOf; 同一伺服器有多個關卡者, 只有第一個回覆並記錄
        let modes = {
            'self': [bad],
            'external': [bad],
            'external after start': [bad],
            'two external': [['badRequest/400', '/400']],
            'self and external': [['badRequest/400', '/400']],
        }
        for (let [mode, results] of Object.entries(modes)) {
            it(`HTTP/1.1, ${mode}: 400 with one record, and the next request is served`, async function() {
                let m = await open(mode)
                for (let method of methods) {
                    for (let target of targets) {
                        assert.deepEqual(await m.ask(raw(method, target)), [method === 'HEAD' ? '400' : F400, [logOf('a')], results], `${method} ${target}`)
                    }
                }
                assert.deepEqual(await m.ask(raw('GET', '/ok')), ['200 reached', [], [results[0].map(() => '/200')]])
            })
        }

        it('HTTP/1.1, self: the source is judged first', async function() {
            let m = await open('self')
            assert.deepEqual(await m.ask(raw('GET', 'x://other.test')), [BAD_HOST, [['a', 'badHost', 'not in the allow list', 403, '(no route)']], [['badHost/403']]])
        })

        it('HTTP/1.1, external: other targets are left to hapi', async function() {
            let m = await open('external')
            assert.deepEqual(await m.ask(raw('OPTIONS', '*')), [HAPI_400, [], [['/400']]])
            assert.deepEqual(await m.ask(raw('GET', 'x://h.test/')), [HAPI_404, [], [['/404']]])
            assert.deepEqual(await m.ask(raw('GET', 'http://h.test')), [HAPI_404, [], [['/404']]])
        })

        for (let mode of ['self', 'external']) {
            it(`HTTP/2, ${mode}: the same, also when the text after the scheme is not a path`, async function() {
                //:scheme為http與https者, Node自己先拒絕不以斜線開頭之:path
                let m = await open(mode, true)
                let ask2 = (method, path, scheme = 'x') => m.ask((port) => call2(port, method, path, { headers: { ':scheme': scheme, ':authority': 'h.test' } }))
                for (let method of methods) {
                    for (let target of targets) {
                        assert.deepEqual(await ask2(method, target), [method === 'HEAD' ? '400' : F400, [logOf('a')], [bad]], `${method} ${target}`)
                    }
                }
                //此種網址沒有主機名稱, 自建伺服器於判定來源時即拒絕
                let refused = mode === 'self' ? [BAD_HOST, [['a', 'badHost', 'not in the allow list', 403, '(no route)']], [['badHost/403']]] : [F400, [logOf('a')], [bad]]
                assert.deepEqual(await ask2('GET', 'x:abc'), refused)
                if (mode === 'external') {
                    assert.deepEqual(await ask2('GET', 'x:a/b'), [HAPI_404, [], [['/404']]])
                    assert.deepEqual(await ask2('GET', 'abc'), [HAPI_400, [], [['/400']]])
                }
                assert.deepEqual(await ask2('GET', '/ok', 'http'), ['200 reached', [], [['/200']]])
            })
        }

        it('server.inject: the same', async function() {
            for (let attach of [undefined, { external: true }]) {
                let seen = []
                let m = await kit.start({ attach, opt: { funLog: (label, safe) => safe.kind && seen.push(safe) }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })
                let r = await m.server.inject({ url: 'x://h.test', headers: { host: 'h.test' } })
                assert.deepEqual([`${r.statusCode} ${r.payload}`, seen], [F400, [{ kind: 'badRequest', reason, reasonCode: 'noPath', status: 400, route: '(no route)' }]])
            }
        })

    })

    it('a server without the gate accepts what the tests above refuse', async function() {
        //對照: 上列拒絕確由關卡造成, 不是hapi或測試工具造成
        let server = Hapi.server({ port: 0, host: '127.0.0.1' })
        server.route({ method: 'POST', path: '/a', handler: () => 'x' })
        await server.start()
        assert.equal(brief(await call(server.info.port, 'POST', '/a', { headers: { host: 'evil.test', origin: 'https://evil.test' } })), '200 x')
        await server.stop()
    })

})
