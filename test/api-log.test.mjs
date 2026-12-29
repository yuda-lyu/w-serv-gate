import assert from 'assert/strict'
import path from 'path'
import { PassThrough, Readable } from 'stream'
import util from 'util'
import { fileURLToPath } from 'url'
import Boom from '@hapi/boom'
import Hapi from '@hapi/hapi'
import inert from '@hapi/inert'
import createServGate from '../src/createServGate.mjs'
import genGate from '../src/_genGate.mjs'
import { AUTH, F401, F500, JSON_TYPE, LIMITS, TOKEN, brief, call, call2, genH2, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第7節: 伺服器端紀錄


let SECRET = 'secret-text'
let boom = () => {
    throw new RangeError(`${SECRET} ${TOKEN} password=abc123xyz`)
}


describe('api-log', function() {
    let kit = useKit()

    it('without funLog: the console gets a summary without the error text', async function() {
        let r = await kit.one(boom)
        assert.equal(brief(r), F500)
        assert.deepEqual(kit.logs, [{ level: 'error', args: ['[w-serv-gate] request failed', { kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a', errType: 'RangeError' }] }])
    })

    it('without funLog: refusals caused by the client are quiet', async function() {
        let m = await kit.start({
            opt: { allowedHosts: ['127.0.0.1'], can: () => false },
            defs: [
                { method: 'POST', path: '/a', gate: 'login', options: { payload: { maxBytes: 5 } }, handler: () => 'x' },
                { method: 'GET', path: '/c', gate: { can: 'x' }, handler: () => 'x' },
            ]
        })
        let asks = [
            ['POST', '/a', {}], ['GET', '/c', { headers: AUTH }], ['GET', '/nope', {}], ['POST', '/a', { headers: { ...AUTH, host: 'evil.test' } }],
            ['POST', '/a', { headers: { ...AUTH, origin: 'https://a.b' } }], ['POST', '/a', { headers: { ...AUTH, 'content-type': 'text/plain' }, body: 'x'.repeat(50) }], ['POST', '/a', { headers: AUTH, body: '{' }],
        ]
        let codes = []
        for (let v of asks) {
            codes.push((await m.call(...v)).status)
        }
        assert.deepEqual(codes, [401, 403, 404, 403, 403, 413, 400])
        assert.deepEqual(kit.logs, [])
    })

    it('every refusal by the gate has its own kind, reason, code of the reason, status and route', async function() {
        let seen = []
        let circular = {}
        circular.a = circular
        let get = (path, gate, handler) => ({ method: 'GET', path, gate, handler })
        let m = await kit.start({
            opt: { allowedHosts: ['127.0.0.1', 'my.test'], can: () => false, funLog: (label, { kind, reason, status, route, reasonCode }) => seen.push([kind, reason, status, route, reasonCode]) },
            defs: [
                get('/a', 'login', () => circular),
                get('/c', { can: 'x' }, () => 'x'),
                { method: 'POST', path: '/s', gate: 'login', options: { payload: { output: 'stream' } }, handler: () => 'x' },
                {
                    ...get('/abandon', 'login', () => 'x'),
                    options: {
                        response: {
                            schema: () => {
                                throw new Error('x')
                            },
                            failAction: (req, h) => h.abandon
                        }
                    }
                },
            ],
        })
        m.server.route({ method: 'GET', path: '/late', handler: () => 'x' })
        let asks = [
            [['GET', '/a', {}], ['unauthorized', 'no token', 401, 'GET /a', 'noToken']],
            [['GET', '/a', { headers: { authorization: 'Bearer z' } }], ['unauthorized', 'wrong token', 401, 'GET /a', 'wrongToken']],
            [['GET', '/c', { headers: AUTH }], ['forbidden', 'can returned false', 403, 'GET /c', 'canFalse']],
            [['GET', '/a', { headers: { ...AUTH, host: 'evil.test' } }], ['badHost', 'not in the allow list', 403, '(no route)', 'notAllowed']],
            [['GET', '/a', { headers: { ...AUTH, host: 'ev il' } }], ['badHost', 'refused by hapi', 403, '(no route)', 'hapiRefused']],
            [['GET', '/a', { headers: { ...AUTH, origin: 'https://a.b' } }], ['badOrigin', 'not in the allow list', 403, '(no route)', 'notAllowed']],
            [['GET', '/late', { headers: AUTH }], ['undeclared', 'the route is not declared', 403, 'GET /late', 'undeclared']],
            [['GET', '/nope', { headers: AUTH }], ['notFound', 'thrown', 404, '(no route)', 'thrown']],
            [['POST', '/s', { headers: { ...AUTH, 'transfer-encoding': 'chunked' }, body: 'x' }], ['lengthRequired', 'refused by headers', 411, 'POST /s', 'badHeaders']],
            [['GET', '/a', { headers: AUTH }], ['badResponse', 'the reply is not serializable', 500, 'GET /a', 'notSerializable']],
            [['GET', '/abandon', { headers: AUTH }], ['handlerError', 'thrown', 500, 'GET /abandon', 'thrown']],
        ]
        for (let [ask, row] of asks) {
            seen.length = 0
            let r = await m.call(...ask)
            assert.equal(r.status, row[2], row[1])
            assert.deepEqual(seen, [row])
        }
    })

    it('the notes of attach have their reasonCode and no kind', async function() {
        for (let [opt, external, codes] of [
            [{ usePublic: true }, false, ['noVerification']],
            [{ token: 'a' }, true, ['externalOnly']],
            [{ usePublic: true }, true, ['noVerification', 'externalOnly']],
            [{ token: 'a' }, false, []],
        ]) {
            let seen = []
            createServGate({ ...opt, funLog: (label, safe) => seen.push(safe) }).attach(Hapi.server(), { external })
            assert.deepEqual(seen, codes.map((reasonCode) => ({ reasonCode })))
        }
    })

    it('a refusal on the route of an external server has the route', async function() {
        let seen = []
        let m = await kit.start({
            opt: { allowedHosts: ['127.0.0.1'], allowedOrigins: [], funLog: (label, { kind, reason, route }) => seen.push([kind, reason, route]) },
            attach: { external: true },
            defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' },
        })
        seen.length = 0 //attach時之提示
        await m.call('GET', '/a', { headers: { ...AUTH, host: 'evil.test' } })
        await m.call('GET', '/a', { headers: { ...AUTH, origin: 'https://a.b' } })
        assert.deepEqual(seen, [['badHost', 'not in the allow list', 'GET /a'], ['badOrigin', 'not in the allow list', 'GET /a']])
    })

    it('errCode of the error is in the summary', async function() {
        await kit.one(() => {
            throw Object.assign(new Error(SECRET), { code: 'ENOENT' })
        })
        assert.deepEqual(kit.safes()[0], { kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a', errType: 'Error', errCode: 'ENOENT' })
    })

    it('the route is its template, not the url, and an unknown path is (no route)', async function() {
        let seen = []
        let m = await kit.start({ opt: { funLog: (label, safe) => seen.push(safe.route) }, defs: { method: 'GET', path: '/items/{id}', vhost: 'my.test', gate: 'login', handler: () => 'x' } })
        await m.call('GET', `/items/${SECRET}?token=${SECRET}`, { headers: { host: 'my.test' } })
        await m.call('GET', `/nope/${SECRET}`)
        assert.deepEqual(seen, ['GET /items/{id} vhost my.test', '(no route)'])
    })

    it('logDetail true writes the summary and the error itself, with the token masked', async function() {
        await kit.one(boom, { opt: { logDetail: true } })
        assert.equal(kit.logs.length, 1)
        let [label, { err, ...others }, ...rest] = kit.logs[0].args
        assert.deepEqual([kit.logs[0].level, label, others, rest], ['error', '[w-serv-gate] request failed', { kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a' }, []])
        assert.ok(err instanceof Error)
        let text = `${err.name} ${err.message} ${err.stack} ${util.inspect(kit.logs[0].args)}`
        assert.equal(text.includes('RangeError'), true)
        assert.equal(text.includes(SECRET), true)
        assert.equal(text.includes(TOKEN), false)
        assert.equal(text.includes('abc123xyz'), false)
    })

    it('logDetail true writes the summary alone when there is no error, and stays quiet for refusals caused by the client', async function() {
        let m = await kit.start({ opt: { logDetail: true }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })
        m.server.route({ method: 'GET', path: '/late', handler: () => 'x' })
        assert.deepEqual([(await m.call('GET', '/a')).status, (await m.call('GET', '/late')).status], [401, 403])
        assert.deepEqual(kit.logs, [{ level: 'error', args: ['[w-serv-gate] request failed', { kind: 'undeclared', reason: 'the route is not declared', reasonCode: 'undeclared', status: 403, route: 'GET /late' }] }])
    })

    it('logDetail true gives only the name, message, code and place of an error whose data is the request of hapi', async function() {
        await kit.one((req) => {
            throw Object.assign(new Error('m1'), { code: 'E1', data: req })
        }, { opt: { logDetail: true }, req: { headers: { ...AUTH, 'x-mark': 'mark5f1c' } } })
        let [, { err }] = kit.logs[0].args
        assert.deepEqual([err.message, err.code, err.data], ['m1', 'E1', undefined])
        assert.equal(util.inspect(kit.logs, { showHidden: true, depth: null }).includes('mark5f1c'), false)
    })

    describe('gate.log: a failure that belongs to no request', function() {

        it('without funLog the console gets a summary without the error text, and logDetail true adds the error', function() {
            let err = Object.assign(new RangeError(`${SECRET} ${TOKEN}`), { code: 'ENOENT' })
            assert.equal(genGate({ token: TOKEN }, LIMITS).log('cleanFailed', err), undefined)
            genGate({ token: TOKEN, tag: 'w-x' }, LIMITS).log('cleanFailed')
            assert.deepEqual(kit.logs, [
                { level: 'error', args: ['[w-serv-gate] task failed', { kind: 'cleanFailed', errType: 'RangeError', errCode: 'ENOENT' }] },
                { level: 'error', args: ['[w-x] task failed', { kind: 'cleanFailed' }] },
            ])
            kit.logs.length = 0
            genGate({ token: TOKEN, logDetail: true }, LIMITS).log('cleanFailed', err)
            let [label, detail] = kit.logs[0].args
            assert.deepEqual([label, detail.kind, detail.err.message], ['[w-serv-gate] task failed', 'cleanFailed', `${SECRET} ***`])
        })

        it('funLog gets it with the masked error, and the console gets nothing', function() {
            let seen = []
            let gate = genGate({ token: TOKEN, funLog: (...args) => seen.push(args) }, LIMITS)
            gate.log('cleanFailed', new Error(`${SECRET} ${TOKEN}`))
            gate.log('cleanFailed')
            assert.deepEqual(seen.map(([label, safe, detail]) => [label, safe, detail && detail.message]), [
                ['[w-serv-gate] task failed', { kind: 'cleanFailed', errType: 'Error' }, `${SECRET} ***`],
                ['[w-serv-gate] task failed', { kind: 'cleanFailed' }, undefined],
            ])
            assert.deepEqual(kit.logs, [])
        })

        it('never throws: a kind that is not a name is unknown, and any value can be given as the error', function() {
            let unreadable = new Proxy({}, {
                get() {
                    throw new Error(SECRET)
                },
            })
            let seen = []
            let funLog = (label, safe) => {
                seen.push(safe.kind)
                throw new Error(SECRET)
            }
            let gate = genGate({ token: TOKEN, funLog }, LIMITS)
            for (let kind of [undefined, null, '', 'a b', SECRET, 5, unreadable, Symbol('x')]) {
                gate.log(kind, new Error('x'))
            }
            for (let err of [undefined, null, 'x', 5, Symbol('x'), unreadable, { data: unreadable }]) {
                gate.log('ok_1', err)
            }
            assert.deepEqual(seen, [...Array(8).fill('unknown'), ...Array(7).fill('ok_1')])
            assert.deepEqual(kit.logs, [])
        })

    })

    it('only exactly true turns logDetail on', async function() {
        for (let logDetail of ['true', 1, {}, false, null]) {
            kit.logs.length = 0
            await kit.one(boom, { opt: { logDetail } })
            assert.equal(kit.texts().join().includes(SECRET), false)
            assert.equal(kit.safes()[0].errType, 'RangeError')
        }
    })

    it('funLog and logDetail are taken only from the own keys of opt', async function() {
        for (let [key, make] of Object.entries({ funLog: (seen) => (...args) => seen.push(args), logDetail: () => true })) {
            kit.logs.length = 0
            let seen = []
            let gate = null
            Object.defineProperty(Object.prototype, key, { value: make(seen), configurable: true, writable: true }) //eslint-disable-line no-extend-native -- 只在建立關卡時存在, 隨即移除
            try {
                gate = genGate({ token: TOKEN }, LIMITS)
            }
            finally {
                delete Object.prototype[key]
            }
            let server = kit.newServer()
            gate.attach(server)
            gate.route({ method: 'GET', path: '/a', gate: 'login', handler: boom })
            await server.start()
            assert.equal(brief(await call(server.info.port, 'GET', '/a', { headers: AUTH })), F500)
            await until(() => kit.logs.length + seen.length > 0, 'the record')
            assert.deepEqual([seen, kit.safes()], [[], [{ kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a', errType: 'RangeError' }]], key)
            assert.equal(kit.texts().join().includes(SECRET), false)
        }
    })

    it('funLog gets every failure with the masked error, and the console gets nothing', async function() {
        let seen = []
        let opt = { funLog: (...args) => seen.push(args), tag: 'w-x', logDetail: true }
        await kit.one(boom, { opt })
        await kit.one(boom, { opt, req: { headers: {} } })
        await kit.one(() => 'x', { opt })
        assert.deepEqual(kit.logs, [])
        assert.equal(seen.length, 2)
        let [label, safe, detail] = seen[0]
        assert.deepEqual([label, safe], ['[w-x] request failed', { kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a', errType: 'RangeError' }])
        assert.equal(detail.message.includes(SECRET), true)
        assert.equal(detail.message.includes(TOKEN), false)
        assert.deepEqual(seen[1], ['[w-x] request failed', { kind: 'unauthorized', reason: 'no token', reasonCode: 'noToken', status: 401, route: 'GET /a' }])
    })

    it('a funLog that throws or rejects has no effect on the reply', async function() {
        for (let funLog of [() => {
            throw new Error('x')
        }, async () => {
            throw new Error('x')
        }]) {
            let r = await kit.one(boom, { opt: { funLog } })
            assert.equal(brief(r), F500)
        }
        assert.deepEqual(kit.logs, [])
    })

    it('a funLog that is not a function is the same as none: a refusal caused by the client is quiet, and an error of the handler is one line of the console', async function() {
        for (let funLog of ['x', {}, 0, null, undefined]) {
            kit.logs.length = 0
            let m = await kit.start({ opt: { funLog }, defs: { method: 'GET', path: '/a', gate: 'login', handler: boom } })
            assert.equal(brief(await m.call('GET', '/a', {})), F401)
            assert.deepEqual(kit.logs, [], String(funLog))
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), F500)
            assert.deepEqual(kit.logs.map((v) => [v.level, v.args[1].kind]), [['error', 'handlerError']], String(funLog))
        }
    })

    it('tag that is not a non-empty string uses the default', async function() {
        for (let tag of ['', 5, null]) {
            kit.logs.length = 0
            await kit.one(boom, { opt: { tag } })
            assert.equal(kit.logs[0].args[0], '[w-serv-gate] request failed')
        }
    })

    it('a failed check gives its error to funLog', async function() {
        let seen = []
        let r = await kit.one(() => 'x', {
            opt: {
                verify: () => {
                    throw new TypeError(SECRET)
                },
                funLog: (label, safe, detail) => seen.push([safe, detail])
            }
        })
        assert.equal(brief(r), F401)
        assert.deepEqual(seen[0][0], { kind: 'unauthorized', reason: 'verify threw', reasonCode: 'verifyThrew', status: 401, route: 'GET /a', errType: 'TypeError' })
        assert.equal(seen[0][1].message, SECRET)
    })

    it('a function that returns nothing: the error is the one of hapi, without a name of this package in it', async function() {
        let seen = []
        assert.equal(brief(await kit.one(() => undefined, { opt: { funLog: (label, safe, detail) => seen.push(detail.message) } })), F500)
        assert.deepEqual(seen, [' method did not return a value, a promise, or throw an error'])
    })

    it('a token of another header that has spaces is not in the records, and opt.token within it is masked', async function() {
        let hide = 'mark5f1c'
        let seen = []
        for (let [tokenHeader, value] of [['x-auth', `Token ${hide}`], ['cookie', `sid=${hide}; lang=zh`]]) {
            for (let logOpt of [{ funLog: (...args) => seen.push(args) }, { logDetail: true }]) {
                seen.length = 0
                kit.logs.length = 0
                let options = { state: { parse: false } }
                //驗證不通過: 關卡自己之紀錄不含權杖
                for (let opt of [{ tokenHeader }, { tokenHeader, verify: () => false }, { tokenHeader, verify: () => 'x' }]) {
                    assert.equal(brief(await kit.one(() => 'x', { opt: { ...opt, ...logOpt }, options, req: { headers: { [tokenHeader]: value } } })), F401)
                }
                assert.deepEqual([seen.length, kit.logs.length], logOpt.logDetail ? [0, 1] : [3, 0])
                assert.equal(util.inspect([seen, kit.logs], { showHidden: true, depth: null }).includes(hide), false)

                //例外之文字含整個標頭值: 其中之opt.token仍遮罩
                seen.length = 0
                kit.logs.length = 0
                await kit.one((q) => {
                    throw new Error(`bad ${q.headers[tokenHeader]}`)
                }, { gate: 'public', opt: { tokenHeader, ...logOpt }, options, req: { headers: { [tokenHeader]: value.replace(hide, TOKEN) } } })
                let text = util.inspect([seen, kit.logs], { showHidden: true, depth: null })
                assert.deepEqual([text.includes('bad '), text.includes(TOKEN)], [true, false])
            }
        }
    })

    describe('the content of the request in an error of 4xx is not given to funLog', function() {
        //hapi於4xx之例外上另附請求之內容; 每列: 伺服器與路由之設定、請求、狀態碼、detail之訊息、含請求內容之屬性(由hapi之原例外取得)
        let MARK = 'mark5f1c'
        let HEX = Buffer.from(MARK).toString('hex').match(/../g).join(' ')
        let hasMark = (v) => {
            let text = util.inspect(v, { showHidden: true, depth: null })
            return text.includes(MARK) || text.includes(HEX) //HEX: Buffer以十六進位顯示
        }
        let fd = path.dirname(fileURLToPath(import.meta.url))
        let state = (opt) => (server) => server.state('s', opt)
        let toss = () => {
            throw Object.assign(new Error(MARK), { _original: { a: MARK }, details: [{ message: MARK, path: [MARK], context: { value: MARK } }] })
        }
        let rethrow = (q, h, err) => {
            throw err
        }
        let post = (headers, body = '{}') => ({ headers: { ...AUTH, ...headers }, body })
        let rows = {
            'a cookie that is not a pair': [{}, { headers: { ...AUTH, cookie: `x=1; ${MARK}` } }, 400, 'Invalid cookie header', ['header']],
            'a cookie with a bad value': [{}, { headers: { ...AUTH, cookie: `a="${MARK}` } }, 400, 'Invalid cookie value', ['data', 'failed', 'header']],
            'a cookie that can not be decoded': [{ before: state({ encoding: 'base64json' }) }, { headers: { ...AUTH, cookie: `s=${MARK}` } }, 400, 'Invalid cookie value', ['data', 'failed', 'header']],
            'a good cookie beside a bad one': [{ before: state({ encoding: 'base64json' }) }, { headers: { ...AUTH, cookie: `g=${MARK}; s=x` } }, 400, 'Invalid cookie value', ['header', 'states']],
            'a cookie without its signature': [{ before: state({ encoding: 'none', sign: { password: 'p'.repeat(32) } }) }, { headers: { ...AUTH, cookie: `s=${MARK}` } }, 400, 'Invalid cookie value', ['data', 'failed', 'header']],
            'a url that can not be parsed': [{ url: `http://a:99999/a?x=${MARK}` }, {}, 400, 'Invalid URL', ['input']],
            'JSON that is broken': [{ method: 'POST' }, post(JSON_TYPE, `{"${MARK}": bad`), 400, 'Invalid request payload JSON format', ['data', 'raw']],
            'JSON with __proto__': [{ method: 'POST' }, post(JSON_TYPE, `{"a":"${MARK}","__proto__":{"b":1}}`), 400, 'Invalid request payload JSON format', ['raw']],
            'a content type that is not known': [{ method: 'POST' }, post({ 'content-type': `a/${MARK}` }, 'x'), 415, 'Unsupported Media Type', ['mime']],
            'the body of a content type that is not known': [{ method: 'POST' }, post({ 'content-type': 'a/b' }, MARK), 415, 'Unsupported Media Type', ['raw']],
            'a file that does not exist': [{ url: `/a/${MARK}.txt`, path: '/a/{p*}', handler: { directory: { path: fd } } }, { headers: AUTH }, 404, 'Not Found', ['data']],
            'data of a Boom thrown by the handler': [{
                handler: () => {
                    throw Boom.conflict('busy', { a: MARK })
                }
            }, { headers: AUTH }, 409, 'busy', ['data']],
        }
        for (let source of ['headers', 'params', 'query', 'payload', 'state']) {
            let cfg = { method: 'POST', path: '/{id}', options: { validate: { [source]: toss, failAction: rethrow } } }
            rows[`an input that is refused by a check: ${source}`] = [cfg, post(JSON_TYPE), 400, `Invalid request ${source} input`, ['_original', 'details', 'message', 'output', 'stack']]
        }

        for (let [name, [cfg, req, status, message, keys]] of Object.entries(rows)) {
            it(name, async function() {
                let { method = 'GET', path: p = '/a', url = '/a', handler = () => 'x', options, before = () => {} } = cfg
                let raws = []
                let seen = []
                let m = await kit.start({
                    opt: { funLog: (...args) => seen.push(args) },
                    before: async (server) => {
                        await server.register(inert)
                        before(server)
                        server.ext('onPreResponse', (q, h) => { //早於關卡之出口, 取得hapi之原例外
                            raws.push(Reflect.ownKeys(q.response).filter((k) => hasMark(q.response[k])).sort())
                            return h.continue
                        })
                    },
                    defs: { method, path: p, gate: 'login', options, handler },
                })
                assert.equal((await m.call(method, url, req)).status, status)
                assert.deepEqual(raws, [keys], 'the error of hapi has the content')
                assert.equal(seen.length, 1)
                assert.equal(hasMark(seen[0]), false, 'funLog gets the content')
                assert.deepEqual([seen[0][2] instanceof Error, seen[0][2].message], [true, message])
            })
        }

        it('an error of 5xx whose data is the request or the reply of hapi is given without it', async function() {
            //以server.inject呼叫另一路由而其回覆中斷時, hapi所拋例外之data為該回覆物件, 由其可取得整個請求
            let kept = null
            let rows = {
                'the reply, by hapi': async (q) => {
                    await q.server.inject({ url: `/part?a=${MARK}`, headers: { cookie: `a=${MARK}` } }).catch((err) => {
                        kept = err
                        throw err
                    })
                },
                'the request': (q) => {
                    kept = Object.assign(new RangeError('x'), { data: q, code: 'E_X' })
                    throw kept
                },
            }
            for (let [name, act] of Object.entries(rows)) {
                let seen = []
                let m = await kit.start({
                    opt: { funLog: (...args) => seen.push(args) },
                    defs: [
                        { method: 'GET', path: '/a', gate: 'login', handler: act },
                        {
                            method: 'GET',
                            path: '/part',
                            gate: 'public',
                            options: { response: { disconnectStatusCode: 500 } },
                            handler: () => {
                                let s = new PassThrough()
                                s.write('part')
                                setTimeout(() => s.destroy(new Error('broken')), 20)
                                return s
                            },
                        },
                    ],
                })
                assert.equal((await m.call('GET', `/a?a=${MARK}`, { headers: { ...AUTH, cookie: `a=${MARK}` } })).status, 500)
                assert.equal(hasMark(kept), true, `${name}: the error has the content`)
                let [, safe, detail] = seen.find((v) => v[1].route === 'GET /a')
                assert.deepEqual([safe.kind, safe.status, detail.name, detail.message, detail.code], ['handlerError', 500, kept.name, kept.message, kept.code], name)
                assert.equal(hasMark(seen), false, `${name}: funLog gets the content`)
            }
        })

        it('an error of 5xx is still given with what it has', async function() {
            let seen = []
            await kit.one(() => {
                throw Object.assign(new Error('x'), { hint: MARK })
            }, { opt: { funLog: (...args) => seen.push(args) } })
            assert.equal(hasMark(seen[0][2]), true)
        })
    })

    describe('a client that leaves while the handler runs', function() {
        let over = 'thrown after the request is over'
        let aborted = ['aborted', 'the connection is ended before the reply is sent', 499, undefined]
        let toss = (err) => () => {
            throw err
        }
        let rows = [
            ['POST', 'returns', () => 'x', [aborted]],
            ['POST', 'returns an object that is not serializable', () => ({ a: 1n }), [aborted]],
            ['POST', 'throws', toss(new RangeError(SECRET)), [['handlerError', over, 500, SECRET], aborted]],
            ['POST', 'throws a Boom of 4xx', toss(Boom.notFound('gone')), [['notFound', over, 404, 'gone'], aborted]],
            ['POST', 'throws a Boom of 499', toss(new Boom.Boom('left', { statusCode: 499 })), [aborted]],
            ['POST', 'throws a Boom of 503', toss(Boom.serverUnavailable('busy')), [['unavailable', over, 503, 'busy'], aborted]],
            ['GET', 'returns', () => 'x', [aborted]],
            ['GET', 'throws', toss(new RangeError(SECRET)), [aborted, ['handlerError', over, 500, SECRET]]],
        ]

        //part, 處理函數先以raw.res自行送出一部分: 標頭已送出, 但其後之例外仍是離開之後才拋出, 不是送出失敗
        let isFail = ([, name]) => name.startsWith('throws')
        for (let [method, name, act, logs, part = false] of [...rows, ...rows.filter(isFail).map((v) => [...v, true])]) {
            it(`${method}${part ? ', after the handler sent a part by raw.res' : ''}, and the handler then ${name}`, async function() {
                let seen = []
                let isIn = false
                let isOut = false
                let r = await kit.one(async (q) => {
                    let { socket } = q.raw.req
                    if (part) {
                        q.raw.res.writeHead(200)
                        q.raw.res.write('own')
                    }
                    isIn = true
                    await until(() => socket.destroyed, 'the end of the connection')
                    await sleep(20)
                    isOut = true
                    return act()
                }, {
                    method,
                    opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message]) },
                    req: { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave: () => until(() => isIn) },
                })
                await until(() => isOut && seen.length >= logs.length, 'the records')
                await sleep(20)
                assert.deepEqual([r.status, r.n, r.m.results], ['HANG', 1, [{ gate: 'login', kind: 'aborted', status: 499 }]])
                assert.deepEqual(seen, logs)
            })
        }

        for (let mode of ['HTTP/1.1', 'HTTP/2']) {
            it(`${mode}, a Boom of 5xx from an own onPreResponse before attach is a reply of its own, not a failure to send: no record`, async function() {
                let seen = []
                let m = await kit.start({
                    opt: { funLog: (...args) => seen.push(args) },
                    serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                    before: (s) => s.ext('onPreResponse', toss(Boom.serverUnavailable('busy'))),
                    defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' },
                })
                let r = await (mode === 'HTTP/2' ? call2(m.port, 'GET', '/a', { headers: AUTH }) : m.call('GET', '/a', { headers: AUTH }))
                await until(() => m.results.length > 0, 'the result')
                assert.deepEqual([r.status, m.results, seen], [503, [{ gate: 'login', kind: '', status: 503 }], []])
            })
        }

        for (let [method, who] of [['GET', 'the handler'], ['POST', 'the handler'], ['GET', 'an own onPreResponse before attach'], ['HEAD', 'an own onPreResponse before attach']]) {
            it(`HTTP/2, ${method}, after ${who} sent a part by raw.res, which then throws`, async function() {
                //HEAD之回覆物件於請求端離開時不發出close, 須看串流
                //HEAD而由處理函數送出者不在此列: 標頭即為全部之回覆, 請求端已收完, 其後之例外屬送出失敗
                let seen = []
                let isIn = false
                let isOut = false
                let act = async (q) => {
                    let { stream } = q.raw.res
                    q.raw.res.writeHead(200)
                    q.raw.res.write('own')
                    isIn = true
                    await until(() => stream.destroyed, 'the end of the stream')
                    await sleep(20)
                    isOut = true
                    throw new RangeError(SECRET)
                }
                let isHandler = who === 'the handler'
                let m = await kit.start({
                    opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message]) },
                    serverOpt: genH2(),
                    before: isHandler ? undefined : (s) => s.ext('onPreResponse', act),
                    defs: { method: method === 'HEAD' ? 'GET' : method, path: '/a', gate: 'login', handler: isHandler ? act : () => 'x' },
                })
                await call2(m.port, method, '/a', { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave: () => until(() => isIn) })
                await until(() => isOut && m.results.length > 0 && seen.length > 1, 'the records')
                await sleep(20)
                assert.deepEqual(m.results, [{ gate: 'login', kind: 'aborted', status: 499 }])
                assert.deepEqual(seen.toSorted(([a], [b]) => a < b ? -1 : 1).map((v) => v.slice(0, 3)), [aborted.slice(0, 3), ['handlerError', over, 500]]) //例外之文字不比: HEAD者hapi已換成「標頭已送出」之例外
            })
        }

        for (let mode of ['HTTP/1.1', 'HTTP/2']) {
            it(`${mode}, and options.timeout.server is reached after that: one record`, async function() {
                //到期所得之503由hapi產生, 不是使用端函數所拋之例外, 不另記一筆
                let seen = []
                let server = 1500
                let n = 0
                let m = await kit.start({
                    opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail]) },
                    serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                    defs: ['GET', 'POST'].map((method) => ({
                        method,
                        path: '/a',
                        gate: 'login',
                        options: { timeout: { server } },
                        handler: () => {
                            n++
                            return new Promise(() => {})
                        },
                    })),
                })
                for (let method of ['GET', 'POST']) {
                    n = 0
                    seen.length = 0
                    m.results.length = 0
                    let opt = { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave: () => until(() => n > 0) }
                    await (mode === 'HTTP/2' ? call2(m.port, method, '/a', opt) : m.call(method, '/a', opt))
                    await sleep(server + 100) //自離開起算, 故必已到期
                    assert.deepEqual([m.results, seen], [[{ gate: 'login', kind: 'aborted', status: 499 }], [aborted]], method)
                }
            })
        }

        it('a Boom of 503 thrown before options.timeout.server is still recorded when an own onPostResponse delays the record past it', async function() {
            let server = 1500
            let seen = []
            let isIn = false
            let before = (s) => s.ext('onPostResponse', () => sleep(server + 100))
            let r = await kit.one(async (q) => {
                let { socket } = q.raw.req
                isIn = true
                await until(() => socket.destroyed, 'the end of the connection')
                throw Boom.serverUnavailable('busy')
            }, {
                method: 'POST',
                before,
                options: { timeout: { server } },
                opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message]) },
                req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => until(() => isIn) },
            })
            await until(() => seen.some(([kind]) => kind === 'aborted'), 'the records')
            assert.deepEqual([r.result, seen], [{ gate: 'login', kind: 'aborted', status: 499 }, [['unavailable', over, 503, 'busy'], aborted]])
        })

        it('disconnectStatusCode of the route is used for the status', async function() {
            let isIn = false
            let r = await kit.one(async (q) => {
                let { socket } = q.raw.req
                isIn = true
                await until(() => socket.destroyed, 'the end of the connection')
                return 'x'
            }, { method: 'POST', options: { response: { disconnectStatusCode: 444 } }, req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => until(() => isIn) } })
            assert.deepEqual(r.result, { gate: 'login', kind: 'aborted', status: 444 })
        })

        for (let status of [500, 504]) {
            for (let mode of ['HTTP/1.1', 'HTTP/2']) {
                it(`${mode}, disconnectStatusCode ${status}: leaving in the middle of the reply is still aborted, and the request is not logged`, async function() {
                    //只看狀態碼會誤為送出失敗, 並把hapi所附之回覆物件(含整個請求)交給紀錄
                    let mark = 'mark5f1c'
                    let seen = []
                    let stream
                    let m = await kit.start({
                        opt: { funLog: (...args) => seen.push(args) },
                        serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                        defs: {
                            method: 'GET',
                            path: '/a',
                            gate: 'login',
                            options: { response: { disconnectStatusCode: status } },
                            handler: () => {
                                stream = new PassThrough()
                                stream.write('p')
                                return stream
                            },
                        },
                    })
                    let opt = { headers: { ...AUTH, cookie: `a=${mark}` }, leave: () => until(() => stream !== undefined && stream.readableLength === 0) }
                    await (mode === 'HTTP/2' ? call2(m.port, 'GET', `/a?a=${mark}`, opt) : m.call('GET', `/a?a=${mark}`, opt))
                    await until(() => m.results.length > 0 && seen.length > 0, 'the record')
                    await sleep(20)
                    assert.deepEqual(m.results, [{ gate: 'login', kind: 'aborted', status }])
                    assert.deepEqual(seen, [['[w-serv-gate] request failed', { kind: 'aborted', reason: aborted[1], reasonCode: 'connectionEnded', status, route: 'GET /a' }]])
                    assert.equal(util.inspect(seen, { showHidden: true, depth: null }).includes(mark), false)
                })
            }
        }

        for (let mode of ['HTTP/1.1', 'HTTP/2']) {
            for (let method of ['GET', 'POST']) {
                for (let [name, make] of [['an object', () => ({ a: 1 })], ['a stream', () => {
                    let s = new PassThrough()
                    s.end('whole')
                    return s
                }]]) {
                    it(`${mode}, ${method}: leaving while an own onPreResponse after the gate still waits, with ${name} as the reply, is aborted with one record`, async function() {
                        //回覆已由關卡之出口交出而尚未送出; hapi於該函數完成後直接結束, 並關閉回覆之串流
                        let seen = []
                        let isIn = false
                        let isOut = false
                        let after = (server) => server.ext('onPreResponse', async (q, h) => {
                            let isGone = false
                            q.raw.res.once('close', () => {
                                isGone = true
                            })
                            isIn = true
                            await until(() => isGone, 'the end of the connection')
                            await sleep(20)
                            isOut = true
                            return h.continue
                        })
                        let m = await kit.start({
                            after,
                            opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail]) },
                            serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                            defs: { method, path: '/a', gate: 'login', handler: make },
                        })
                        let opt = { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave: () => until(() => isIn) }
                        await (mode === 'HTTP/2' ? call2(m.port, method, '/a', opt) : m.call(method, '/a', opt))
                        await until(() => isOut && m.results.length > 0 && seen.length > 0, 'the record')
                        await sleep(20)
                        assert.deepEqual([m.results, seen], [[{ gate: 'login', kind: 'aborted', status: 499 }], [aborted]])
                    })
                }
            }
        }

        //swaps, 出口之後之onPreResponse換掉回覆: 目前之回覆已不是出口所交出者, 結果仍只看請求端是否離開; wait為等到請求端離開
        let swaps = {
            'replaces the reply, and a later one still waits': [(server, wait) => {
                server.ext('onPreResponse', (q, h) => h.response({ b: 2 }))
                server.ext('onPreResponse', async (q, h) => {
                    await wait(q)
                    return h.continue
                })
            }, 'aborted', 499, [aborted]],
            'waits and then replaces the reply': [(server, wait) => server.ext('onPreResponse', async (q, h) => {
                await wait(q)
                return h.response({ b: 2 })
            }), 'aborted', 499, [aborted]],
            'waits and then throws a Boom of 4xx': [(server, wait) => server.ext('onPreResponse', async (q) => {
                await wait(q)
                throw Boom.notFound('gone')
            }), 'aborted', 499, [['notFound', over, 404, 'gone'], aborted]],
            'waits and then throws': [(server, wait) => server.ext('onPreResponse', async (q) => {
                await wait(q)
                throw new RangeError(SECRET)
            }), 'sendFailed', 500, [['sendFailed', 'the reply can not be sent', 500, SECRET]]],
        }
        for (let mode of ['HTTP/1.1', 'HTTP/2']) {
            for (let [name, [add, kind, status, logs]] of Object.entries(swaps)) {
                it(`${mode}: leaving while an own onPreResponse after the gate ${name}`, async function() {
                    let seen = []
                    let isIn = false
                    let isOut = false
                    let wait = async (q) => {
                        let isGone = false
                        q.raw.res.once('close', () => {
                            isGone = true
                        })
                        isIn = true
                        await until(() => isGone, 'the end of the connection')
                        await sleep(20)
                        isOut = true
                    }
                    let m = await kit.start({
                        after: (server) => add(server, wait),
                        opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message]) },
                        serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                        defs: ['GET', 'POST'].map((method) => ({ method, path: '/a', gate: 'login', handler: () => ({ a: 1 }) })),
                    })
                    for (let method of ['GET', 'POST']) {
                        isIn = false
                        isOut = false
                        seen.length = 0
                        m.results.length = 0
                        let opt = { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave: () => until(() => isIn) }
                        await (mode === 'HTTP/2' ? call2(m.port, method, '/a', opt) : m.call(method, '/a', opt))
                        await until(() => isOut && m.results.length > 0, 'the result')
                        await sleep(20)
                        assert.deepEqual([m.results, seen], [[{ gate: 'login', kind, status }], logs], method)
                    }
                })
            }
        }

        it('a function failAction of pre that then fails gives the same result as failAction error', async function() {
            for (let failAction of ['error', () => {
                throw new RangeError(SECRET)
            }]) {
                let seen = []
                let isIn = false
                let isOut = false
                let method = async (q) => {
                    let { socket } = q.raw.req
                    isIn = true
                    await until(() => socket.destroyed, 'the end of the connection')
                    await sleep(20)
                    isOut = true
                    throw new RangeError(SECRET)
                }
                let r = await kit.one(() => 'x', {
                    method: 'POST',
                    options: { pre: [{ method, assign: 'a', failAction }] },
                    opt: { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message]) },
                    req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}', leave: () => until(() => isIn) },
                })
                await until(() => isOut && seen.length >= 2, 'the records')
                await sleep(20)
                assert.deepEqual([r.n, r.m.results, seen], [0, [{ gate: 'login', kind: 'aborted', status: 499 }], [['handlerError', over, 500, SECRET], aborted]], typeof failAction)
            }
        })

        it('server.inject, whose request never leaves, still gets the reply of a failAction that fails', async function() {
            let toss = () => {
                throw new RangeError(SECRET)
            }
            let seen = []
            let opt = { funLog: (label, { kind, reason, status }) => seen.push([kind, reason, status]) }
            let m = await kit.start({ opt, defs: { method: 'POST', path: '/a', gate: 'login', options: { pre: [{ method: toss, assign: 'a', failAction: toss }] }, handler: () => 'x' } })
            let r = await m.server.inject({ method: 'POST', url: '/a', headers: AUTH, payload: '{}' })
            assert.equal(`${r.statusCode} ${r.payload}`, F500)
            assert.deepEqual([m.results, seen], [[{ gate: 'login', kind: 'handlerError', status: 500 }], [['handlerError', 'thrown', 500]]])
        })
    })

    describe('an own onPreResponse that answers by itself and returns h.abandon or h.close', function() {
        //回覆由使用端以raw.res送出, hapi沒有回覆物件: 連線已斷而回覆沒有送完者才是請求端離開, 註冊於attach之前或之後皆同
        let aborted = ['aborted', 'the connection is ended before the reply is sent', 499]
        let isIn = false

        //gone, 等到本請求之連線中斷或串流關閉; HTTP/2之HEAD, 回覆物件不發出close, 故監聽串流
        let gone = (q) => new Promise((resolve) => {
            let pipe = q.raw.res.stream || q.raw.res
            pipe.once('close', resolve)
            isIn = true
        })
        let begin = (q) => {
            q.raw.res.writeHead(200)
            q.raw.res.write('own')
        }
        let whole = (q) => {
            q.raw.res.writeHead(200)
            q.raw.res.end('own')
        }

        //acts, [請求端是否離開, 返回之前所做之事, 所測之方法]
        let all = ['GET', 'HEAD', 'POST']
        let acts = {
            'replies whole': [false, whole, all],
            'replies whole, and the client has all of it': [false, async (q) => {
                let end = gone(q)
                whole(q)
                await end
            }, all],
            'replies in part, and the rest is sent later': [false, (q) => {
                begin(q)
                until(() => q.info.completed > 0, 'the end of the request').then(() => q.raw.res.end()) //h.close者, hapi已先結束回覆
            }, all],
            'waits, and the client leaves': [true, gone, all],
            'waits, and replies only after the client left': [true, async (q) => {
                await gone(q)
                whole(q)
            }, all],
            'replies in part, and the client leaves': [true, async (q) => {
                let end = gone(q)
                begin(q)
                await end
            }, ['GET', 'POST']], //HEAD之回覆只有標頭, 已送完
        }
        for (let mode of ['HTTP/1.1', 'HTTP/2']) {
            for (let when of ['before', 'after']) {
                for (let [name, [isLeaving, act, methods]] of Object.entries(acts)) {
                    it(`${mode}, registered ${when} attach: ${name}`, async function() {
                        let seen = []
                        let end = ''
                        let ext = (server) => server.ext('onPreResponse', async (q, h) => {
                            await act(q)
                            return h[end]
                        })
                        let m = await kit.start({
                            [when]: ext,
                            opt: { funLog: (label, { kind, reason, status }) => seen.push([kind, reason, status]) },
                            serverOpt: mode === 'HTTP/2' ? genH2() : undefined,
                            defs: ['GET', 'POST'].map((method) => ({ method, path: '/a', gate: 'login', handler: () => 'x' })),
                        })
                        for (end of ['abandon', 'close']) {
                            for (let method of methods) {
                                isIn = false
                                seen.length = 0
                                m.results.length = 0
                                let leave = isLeaving ? () => until(() => isIn, 'the request') : null
                                let opt = { headers: { ...AUTH, ...JSON_TYPE }, body: method === 'POST' ? '{}' : undefined, leave }
                                let r = await (mode === 'HTTP/2' ? call2(m.port, method, '/a', opt) : m.call(method, '/a', opt))
                                await until(() => m.results.length > 0, 'the result')
                                await sleep(20)
                                let tag = `${method} h.${end}`
                                if (isLeaving) {
                                    assert.deepEqual([m.results, seen], [[{ gate: 'login', kind: 'aborted', status: 499 }], [aborted]], tag)
                                }
                                else {
                                    assert.equal(brief(r), method === 'HEAD' ? '200' : '200 own', tag)
                                    assert.deepEqual([m.results, seen], [[{ gate: 'login', kind: '', status: 0 }], []], tag)
                                }
                            }
                        }
                    })
                }
            }
        }
    })

    it('a reply that can not be turned into JSON gives its error to funLog', async function() {
        let toss = () => {
            throw new TypeError(SECRET)
        }
        for (let [toJSON, message] of [[() => undefined, 'the reply is not serializable to JSON'], [toss, SECRET]]) {
            let seen = []
            let opt = { funLog: (label, safe, detail) => seen.push([safe.reason, detail.message]) }
            assert.equal((await kit.one(() => ({ toJSON }), { opt })).status, 500)
            assert.deepEqual(seen, [['the reply is not serializable', message]])
        }
    })

    it('resultOf before the reply is made has the status 0', async function() {
        let r = await kit.one((q, h, gate) => gate.resultOf(q))
        assert.equal(brief(r), '200 {"gate":"login","kind":"","status":0}')
        assert.deepEqual(r.result, { gate: 'login', kind: '', status: 200 })
    })

    it('resultOf gives an access log for every request', async function() {
        let m = await kit.start({
            opt: { can: () => false },
            defs: [
                { method: 'GET', path: '/a', gate: 'login', handler: () => ({ a: 1 }) },
                { method: 'GET', path: '/p', gate: 'public', handler: boom },
                { method: 'GET', path: '/c', gate: { can: 'x' }, handler: () => 'x' },
            ],
            //selfGuarded之錯誤由註冊它的套件負責, 關卡不給種類, 狀態碼照原樣; 串流送到一半才出錯者亦同
            attach: { selfGuarded: [{ method: 'GET', path: '/own' }, { method: 'GET', path: '/own-stream' }] },
            before: (server) => server.route([
                {
                    method: 'GET',
                    path: '/own',
                    handler: () => {
                        throw Boom.conflict('x')
                    },
                },
                {
                    method: 'GET',
                    path: '/own-stream',
                    handler: () => Readable.from((async function*() {
                        yield Buffer.from('part')
                        await sleep(20)
                        throw new Error('broken')
                    })(), { objectMode: false }),
                },
            ]),
        })
        for (let p of ['/a', '/p', '/c', '/nope', '/own', '/own-stream']) {
            await m.call('GET', p, { headers: AUTH })
        }
        await until(() => m.results.length === 6)
        assert.deepEqual(m.results, [
            { gate: 'login', kind: '', status: 200 },
            { gate: 'public', kind: 'handlerError', status: 500 },
            { gate: { can: 'x' }, kind: 'forbidden', status: 403 },
            { gate: null, kind: 'notFound', status: 404 },
            { gate: 'selfGuarded', kind: '', status: 409 },
            { gate: 'selfGuarded', kind: '', status: 500 },
        ])
    })

})
