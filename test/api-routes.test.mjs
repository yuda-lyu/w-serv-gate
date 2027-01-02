import assert from 'assert/strict'
import Hapi from '@hapi/hapi'
import inert from '@hapi/inert'
import genGate from '../src/_genGate.mjs'
import { AUTH, BIN_TYPE, F401, F403, F404, F500, JSON_TYPE, LIMITS, TOKEN, brief, call, fail, throwsWith, until, useKit } from './tools/gateKit.mjs'


//規格第3節: 路由之宣告格式; 2.4: 啟動檢查與兩種掛載模式; 2.5: table


let ok = () => 'reached'
let raw = { method: 'GET', path: '/raw', handler: ok }


describe('api-routes', function() {
    let kit = useKit()

    describe('declarations', function() {

        //expectRefused, 定義被拒且伺服器上沒有任何路由
        let expectRefused = async (defs, message, cfg = {}) => {
            let m = await kit.start({ ...cfg, noStart: true })
            throwsWith(() => m.gate.route(defs), message)
            throwsWith(() => m.gate.check(defs), message) //只檢查者與註冊者為同一檢查
            assert.deepEqual(m.gate.table(), [])
        }

        it('check does what route checks and registers nothing, before and after attach', async function() {
            let opt = { token: TOKEN, can: () => true }
            let good = [{ ...raw, gate: 'login' }, { ...raw, path: '/c', gate: { can: 'x' }, options: { pre: [ok] } }]
            let bad = [...good, { ...raw, path: '/d' }]
            let message = 'route: invalid defs[2].gate: must be \'public\', \'login\', { can: a non-empty string } or { check: a function } (GET /d)'
            let gate = genGate(opt, LIMITS)
            assert.equal(gate.check(good), undefined)
            assert.equal(gate.check([]), undefined)
            throwsWith(() => gate.check(bad), message)
            let server = kit.newServer({ routes: { json: { escape: true } } })
            gate.attach(server)
            throwsWith(() => gate.check(good), 'route: invalid server: must not have routes.json.escape (GET /raw, GET /c)') //伺服器之設定於掛上後才檢查得到
            assert.equal(gate.check([]), undefined)

            let m = await kit.start({ opt, noStart: true })
            assert.equal(m.gate.check(good), undefined)
            assert.equal(m.gate.check({ ...raw, gate: 'login', options: { auth: 'nope' } }), undefined) //由hapi檢查者不在內
            assert.deepEqual([m.gate.table(), m.server.table()], [[], []])
            m.gate.route(good)
            assert.deepEqual(m.gate.table().map((v) => v.path), ['/c', '/raw'])
            await m.server.start()
            let ask = async (headers) => brief(await call(m.server.info.port, 'GET', '/raw', { headers }))
            assert.deepEqual([await ask({}), await ask(AUTH)], [F401, '200 reached'])
        })

        it('public, login and { can } decide who can use the route', async function() {
            let m = await kit.start({
                opt: { can: ({ name }) => name === 'on' },
                defs: [
                    { method: 'GET', path: '/public', gate: 'public', handler: ok },
                    { method: 'GET', path: '/login', gate: 'login', handler: ok },
                    { method: 'GET', path: '/on', gate: { can: 'on' }, handler: ok },
                    { method: 'GET', path: '/off', gate: { can: 'off' }, handler: ok },
                ],
            })
            let ask = async (path) => [brief(await m.call('GET', path)), brief(await m.call('GET', path, { headers: AUTH }))]
            assert.deepEqual(await ask('/public'), ['200 reached', '200 reached'])
            assert.deepEqual(await ask('/login'), [F401, '200 reached'])
            assert.deepEqual(await ask('/on'), [F401, '200 reached'])
            assert.deepEqual(await ask('/off'), [F401, F403])
        })

        it('a missing or wrong gate is refused and all of them are listed', async function() {
            let must = 'must be \'public\', \'login\', { can: a non-empty string } or { check: a function }'
            let bads = [undefined, null, 'Public', '', true, {}, { can: '' }, { can: 5 }, { can: ok }, { can: 'a', or: 'b' }, ['login'], ok]
            let badChecks = [
                ...[undefined, null, true, 'verify', {}, [ok], Promise.resolve(ok)].map((check) => ({ check })),
                { check: ok, can: 'a' }, { check: ok, can: undefined }, { check: ok, verify: ok }, { check: undefined, can: 'a' }, { Check: ok },
            ]
            for (let gate of [...bads, ...badChecks]) {
                await expectRefused([{ ...raw, path: '/a', gate }, { ...raw, path: '/ok', gate: 'login' }, { ...raw, method: 'POST', path: '/b', vhost: 'X.y' }],
                    `route: invalid defs[0].gate, defs[2].gate: ${must} (GET /a, POST /b vhost X.y)`)
                await expectRefused({ ...raw, path: '/a', gate }, `route: invalid defs[0].gate: ${must} (GET /a)`)
            }
        })

        it('{ can } without opt.can is refused, also with usePublic', async function() {
            for (let opt of [{}, { usePublic: true }]) {
                await expectRefused([{ ...raw, path: '/a', gate: { can: 'x' } }, { ...raw, gate: 'login' }],
                    'route: invalid opt.can: must be a function when a route declares { can } (GET /a)', { opt })
            }
        })

        it('a definition must be a plain object with method and path', async function() {
            for (let def of [undefined, null, 5, 'x', [[raw]], new Map()]) {
                await expectRefused(def, 'route: invalid defs[0]: must be a plain object')
            }
            await expectRefused([{ ...raw, gate: 'login' }, 5], 'route: invalid defs[1]: must be a plain object')
            for (let bad of [{ method: undefined }, { path: undefined }, { method: '' }, { method: [] }, { method: ['GET', ''] }, { path: '' }, { path: 5 }]) {
                await expectRefused({ ...raw, gate: 'login', ...bad }, 'route: invalid defs[0]: must have method and path')
            }
        })

        it('top-level keys other than the listed ones are refused', async function() {
            for (let k of ['config', 'rules', 'at', 'others']) {
                await expectRefused({ ...raw, gate: 'login', [k]: {} }, `route: invalid defs[0].${k}: must not be given (GET /raw)`)
            }
        })

        it('each hapi setting that would weaken the gate is refused', async function() {
            let ext = { method: ok }
            let rows = [
                ['handler', { handler: undefined }, 'be a function or a hapi handler object'],
                ['handler', { handler: 'x' }, 'be a function or a hapi handler object'],
                ['options', { options: () => ({}) }, 'be a plain object'],
                ['options', { options: null }, 'be a plain object'],
                ['options.handler', { options: { handler: ok } }, 'not be given'],
                ['options.rules', { options: { rules: {} } }, 'not be given'],
                ['options.json', { options: { json: {} } }, 'not be given'],
                ['options.ext', { options: { ext: 5 } }, 'be a plain object'],
                ['options.payload', { options: { payload: 'x' } }, 'be a plain object'],
                ['options.response', { options: { response: null } }, 'be a plain object'],
                ['options.state', { options: { state: [] } }, 'be a plain object'],
                ['options.validate', { options: { validate: null } }, 'be a plain object'],
                ['options.pre', { options: { pre: { method: ok } } }, 'be an array'],
                ['options.ext.onPreAuth', { options: { ext: { onPreAuth: ext } } }, 'not be given'],
                ['options.ext.onPreResponse', { options: { ext: { onPreResponse: ext } } }, 'not be given'],
                ['options.ext.onPostResponse', { options: { ext: { onPostResponse: ext } } }, 'not be given'],
                ...['ignore', 'log', ok].map((v) => ['options.payload.failAction', { options: { payload: { failAction: v } } }, 'be \'error\'']),
                ...[ok, 'x'].map((v) => ['options.state.failAction', { options: { state: { failAction: v } } }, 'be \'error\', \'log\' or \'ignore\'']),
                ...['ignore', 'log'].map((v) => ['options.validate.failAction', { options: { validate: { failAction: v } } }, 'be \'error\' or a function']),
                ...[true, false, null, { origin: ['*'] }].map((v) => ['options.cors', { options: { cors: v } }, 'be an object without origin, use opt.allowedOrigins']),
            ]
            for (let [key, part, desc] of rows) {
                await expectRefused([{ ...raw, path: '/first', gate: 'login' }, { ...raw, method: 'POST', gate: 'login', ...part }], `route: invalid defs[1].${key}: must ${desc} (POST /raw)`)
            }
        })

        it('a server with routes.json.escape is refused', async function() {
            let serverOpt = { routes: { json: { escape: true } } }
            await expectRefused([{ ...raw, gate: 'login' }, { ...raw, method: 'POST', gate: 'login' }], 'route: invalid server: must not have routes.json.escape (GET /raw, POST /raw)', { serverOpt })
            await expectRefused({ ...raw, gate: 'login' }, 'route: invalid server: must not have routes.json.escape (GET /raw)', { serverOpt })
        })

        it('a definition with gate given directly to server.route throws', function() {
            assert.throws(() => Hapi.server().route({ ...raw, gate: 'login' }), /"gate" is not allowed/)
        })

        it('a definition refused by hapi throws the message of hapi', async function() {
            let m = await kit.start({ noStart: true })
            assert.throws(() => m.gate.route([{ ...raw, gate: 'login' }, { ...raw, gate: 'login' }]), /New route \/raw conflicts with existing \/raw/)
            assert.throws(() => m.gate.route({ ...raw, path: '/x', gate: 'login', options: { auth: 'nope' } }), /Unknown authentication strategy nope/)
            assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { pre: [5] } }), /pre/)
            assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { ext: { onPreHandler: 5 } } }), /onPreHandler/)
            assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { payload: { maxBytes: 5 } } }), /Cannot set payload settings on HEAD or GET request/)
            assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', vhost: 5 }), /vhost/)
            for (let onPreHandler of [ok, [ok], [[{ method: ok }]]]) { //只收{ method, options }或其陣列
                assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { ext: { onPreHandler } } }), /onPreHandler.* must be of type object/)
            }
            for (let item of [null, 'x', {}, { method: 5 }, { method: ok, other: 1 }, [[]]]) {
                assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { pre: [item] } }), /pre/)
            }
            for (let item of [{}, { method: 5 }, { method: ok, other: 1 }, { method: ok, options: { other: 1 } }]) {
                assert.throws(() => m.gate.route({ ...raw, path: '/y', gate: 'login', options: { ext: { onPreHandler: item } } }), /onPreHandler/)
            }
        })

        it('method HEAD is refused by hapi, and a GET route also serves HEAD with the same checks', async function() {
            let m = await kit.start({ noStart: true })
            for (let method of ['HEAD', 'head', ['HEAD'], ['GET', 'HEAD']]) {
                assert.throws(() => m.gate.route({ ...raw, path: '/h', method, gate: 'login' }), { message: 'Cannot set HEAD route: /h' })
            }
            m.gate.route({ ...raw, path: '/any', method: '*', gate: 'login' })
            await m.server.start()
            //['GET', 'HEAD']者已註冊GET, 仍受保護
            for (let path of ['/h', '/any']) {
                let port = m.server.info.port
                let status = async (method, headers) => (await call(port, method, path, { headers })).status
                assert.deepEqual([await status('GET'), await status('HEAD'), await status('GET', AUTH), await status('HEAD', AUTH)], [401, 401, 200, 200], path)
            }
        })

        it('route returns undefined and accepts an empty batch', async function() {
            let m = await kit.start({ noStart: true })
            assert.equal(m.gate.route([]), undefined)
            assert.equal(m.gate.route({ ...raw, gate: 'login' }), undefined)
        })

        it('an array of one method is accepted', async function() {
            let m = await kit.start({ defs: { method: ['GET'], path: '/a', gate: 'login', handler: ok } })
            assert.deepEqual([(await m.call('GET', '/a')).status, (await m.call('GET', '/a', { headers: AUTH })).status], [401, 200])
        })

        it('several methods and hosts in one definition each become a guarded route', async function() {
            let m = await kit.start({ defs: { method: ['get', 'POST'], path: '/a', vhost: ['b.test', 'a.test'], gate: 'login', options: { payload: undefined }, handler: ok } })
            assert.deepEqual(m.gate.table().sort((a, b) => a.method < b.method ? -1 : 1), [
                { method: 'GET', path: '/a', vhost: 'a.test,b.test', gate: 'login' },
                { method: 'POST', path: '/a', vhost: 'a.test,b.test', gate: 'login' },
            ])
            let ask = (method, headers) => m.call(method, '/a', { headers: { host: 'b.test', ...headers } })
            assert.equal(brief(await ask('GET')), F401)
            assert.equal(brief(await ask('POST')), F401)
            assert.equal(brief(await ask('GET', AUTH)), '200 reached')
            assert.equal(brief(await ask('POST', AUTH)), '200 reached')
        })

        it('method * is guarded for every method', async function() {
            let m = await kit.start({ defs: { method: '*', path: '/{p*}', gate: 'login', handler: (req) => `${req.method} ${req.payload === null ? '' : req.payload}`.trim() } })
            assert.deepEqual(m.gate.table(), [{ method: '*', path: '/{p*}', vhost: '', gate: 'login' }])
            for (let method of ['GET', 'POST', 'DELETE']) {
                assert.equal(brief(await m.call(method, '/x/y')), F401)
            }
            assert.equal(brief(await m.call('GET', '/x/y', { headers: AUTH })), '200 get undefined')
            assert.equal(brief(await m.call('PUT', '/x/y', { headers: { ...AUTH, 'content-type': 'text/plain' }, body: 'abc' })), '200 put abc')
        })

    })

    describe('hapi settings that still work', function() {

        it('pre, bind, app, onPreHandler, onPostHandler and their order after the gate', async function() {
            let seen = []
            let mark = (k) => function (req, h) {
                seen.push(`${k} ${this.z}`)
                return h.continue
            }
            let options = {
                bind: { z: 1 },
                app: { mine: 5 },
                tags: ['x'],
                pre: [
                    { method: () => 'a', assign: 'k' },
                    [{ method: async () => 'b', assign: 'm' }, () => 'c'],
                    {
                        method: () => {
                            throw new Error('x')
                        },
                        assign: 'n',
                        failAction: 'ignore'
                    },
                ],
                //ext之this由其自己之options.bind決定, 不是路由之bind
                ext: { onPreHandler: { method: mark('preHandler'), options: { bind: { z: 2 } } }, onPostHandler: [{ method: [mark('post1'), mark('post2')], options: { bind: { z: 3 } } }] },
            }
            let r = await kit.one(function (req) {
                seen.push('handler')
                return { k: req.pre.k, m: req.pre.m, n: req.pre.n instanceof Error, app: req.route.settings.app.mine }
            }, { options })
            assert.equal(brief(r), '200 {"k":"a","m":"b","n":true,"app":5}')
            assert.deepEqual(seen, ['preHandler 2', 'handler', 'post1 3', 'post2 3'])
        })

        it('the handler gets the bind object as this', async function() {
            let m = await kit.start({
                defs: {
                    method: 'GET',
                    path: '/a',
                    gate: 'public',
                    options: { bind: { z: 7 } },
                    handler: function() {
                        return this.z
                    }
                }
            })
            assert.equal(brief(await m.call('GET', '/a')), '200 7')
        })

        it('the functions of validate also get it, with the value and the options of hapi', async function() {
            let query = function(v, { context }) {
                return { b: v.b, z: this.z, p: context.params.p }
            }
            let m = await kit.start({
                defs: { method: 'GET', path: '/{p}', gate: 'public', options: { bind: { z: 7 }, validate: { query } }, handler: (q) => q.query }
            })
            assert.equal(brief(await m.call('GET', '/a?b=1')), '200 {"b":"1","z":7,"p":"a"}')
        })

        it('response.schema is checked on the value returned by the handler', async function() {
            let options = {
                response: {
                    schema: (v) => {
                        if (v.a !== 1) {
                            throw new Error('x')
                        }
                    },
                },
            }
            assert.equal(brief(await kit.one(() => ({ a: 1 }), { options })), '200 {"a":1}')
            assert.equal(brief(await kit.one(() => ({ a: 2 }), { options })), F500)
        })

        it('validate runs after the gate; its function failAction and the server default one are used', async function() {
            let n = 0
            let validate = {
                query: () => {
                    n++
                    throw new Error('secret')
                },
            }
            let m = await kit.start({ defs: { ...raw, gate: 'login', options: { validate } } })
            assert.equal(brief(await m.call('GET', '/raw')), F401)
            assert.equal(n, 0)
            assert.equal(brief(await m.call('GET', '/raw', { headers: AUTH })), fail(400, 'bad request', 'badRequest'))
            assert.equal(n, 1)

            let failAction = (req, h, err) => h.response(`own ${err.message}`).code(422).takeover()
            assert.equal(brief(await kit.one(ok, { options: { validate: { ...validate, failAction } } })), '422 own secret')
            assert.equal(brief(await kit.one(ok, { options: { validate }, serverOpt: { routes: { validate: { failAction } } } })), '422 own secret')
        })

        it('a server default of ignore for payload and validate does not let bad input through', async function() {
            let serverOpt = { routes: { payload: { failAction: 'ignore' }, validate: { failAction: 'ignore' } } }
            let r = await kit.one(ok, { method: 'POST', serverOpt, req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{bad' } })
            assert.deepEqual([brief(r), r.n], [fail(400, 'bad request', 'badRequest'), 0])
            let options = {
                validate: {
                    payload: () => {
                        throw new Error('x')
                    },
                },
            }
            r = await kit.one(ok, { method: 'POST', serverOpt, options, req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' } })
            assert.deepEqual([brief(r), r.n], [fail(400, 'bad request', 'badRequest'), 0])
        })

        it('state.failAction log and ignore are kept; a server default function is not run', async function() {
            let cookie = { headers: { ...AUTH, cookie: 'a="' } }
            for (let failAction of ['log', 'ignore']) {
                assert.equal(brief(await kit.one(ok, { options: { state: { failAction } }, req: cookie })), '200 reached')
                assert.equal(brief(await kit.one(ok, { serverOpt: { routes: { state: { failAction } } }, req: cookie })), '200 reached')
            }
            assert.equal(brief(await kit.one(ok, { options: { state: { parse: false } }, req: cookie })), '200 reached')
            assert.equal(brief(await kit.one(ok, { req: cookie })), fail(400, 'bad request', 'badRequest'))
            let n = 0
            let failAction = (req, h) => {
                n++
                return h.response('early').takeover()
            }
            for (let options of [undefined, { state: { parse: true } }]) {
                let r = await kit.one(ok, { options, serverOpt: { routes: { state: { failAction } } }, req: cookie })
                assert.deepEqual([brief(r), r.n, n], [fail(400, 'bad request', 'badRequest'), 0, 0])
            }
        })

        it('server.rules can not replace the gate, its guard function or the fail actions', async function() {
            let bypass = { method: (req, h) => h.response('bypass').takeover() }
            let before = (server) => server.rules(() => ({ ext: { onPreAuth: bypass }, pre: [{ method: () => 5, assign: 'k' }], validate: { failAction: 'ignore' }, payload: { failAction: 'ignore' } }))
            let m = await kit.start({ defs: { ...raw, method: 'POST', gate: 'login' }, before })
            assert.equal(brief(await m.call('POST', '/raw')), F401)
            assert.equal(brief(await m.call('POST', '/raw', { headers: { ...AUTH, ...JSON_TYPE }, body: '{bad' })), fail(400, 'bad request', 'badRequest'))
            assert.equal(brief(await m.call('POST', '/raw', { headers: AUTH })), '200 reached')
        })

        describe('extensions that hapi adds while it registers a route', function() {
            //server.rules與物件形式處理函數之defaults所給之ext, 於註冊時才併入路由; 不接受, 且該路由不可使用
            let refused = (names) => `route: invalid server: server.rules and the defaults of a handler must not give ext, use options.ext or server.ext (${names})`
            let genPlaces = (point, method) => {
                let ext = { [point]: { method } }
                return {
                    'server.rules': [(server) => server.rules(() => ({ ext })), ok],
                    'the defaults of a handler': [(server) => {
                        server.decorate('handler', 'own', Object.assign(() => ok, { defaults: { ext } }))
                    }, { own: {} }],
                }
            }

            for (let point of ['onCredentials', 'onPostAuth', 'onPreHandler', 'onPostHandler']) {
                it(`${point}: refused with the routes listed, and the server does not start`, async function() {
                    for (let [name, [before, handler]] of Object.entries(genPlaces(point, (q, h) => h.continue))) {
                        let m = await kit.start({ before, noStart: true })
                        throwsWith(() => m.gate.route([{ ...raw, method: ['GET', 'POST'], handler, gate: 'login' }, { ...raw, path: '/b', handler, gate: 'public' }]), refused('GET /raw, POST /raw, GET /b'))
                        assert.deepEqual(m.gate.table().map((v) => v.gate), [null, null, null], name)
                        await assert.rejects(m.server.start(), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /b, GET /raw, POST /raw)' }, name)
                    }
                })
            }

            for (let [mode, attach, reasonCode] of [['a started self-built server', undefined, 'undeclared'], ['an external server', { external: true }, 'routeRefused']]) {
                it(`the refused route of ${mode} answers 403, and neither the extension nor the handler is run`, async function() {
                    let n = 0
                    let count = () => {
                        n++
                        return 'x'
                    }
                    for (let [name, [before]] of Object.entries(genPlaces('onPreHandler', count)).slice(0, 1)) {
                        let seen = []
                        let m = await kit.start({ attach, before, opt: { funLog: (label, safe) => seen.push([safe.kind, safe.reasonCode, safe.status]) } })
                        assert.throws(() => m.gate.route({ ...raw, handler: count, gate: 'public' }), { message: refused('GET /raw') })
                        seen.length = 0 //attach時之提示
                        assert.deepEqual([brief(await m.call('GET', '/raw')), n, seen], [fail(403, 'forbidden', 'undeclared'), 0, [['undeclared', reasonCode, 403]]], name)
                        assert.deepEqual(m.results, [{ gate: null, kind: 'undeclared', status: 403 }], name)
                    }
                })
            }

            it('rules of the server also apply to a gate of a plugin', async function() {
                let server = kit.newServer()
                server.rules(() => ({ ext: { onPreHandler: { method: (q, h) => h.continue } } }))
                let gate = genGate({ token: TOKEN, funLog: () => {} }, LIMITS)
                await assert.rejects(server.register({
                    name: 'p',
                    register: (s) => {
                        gate.attach(s, { external: true })
                        gate.route({ ...raw, gate: 'login' })
                    },
                }, { routes: { prefix: '/p' } }), { message: refused('GET /p/raw') })
            })

            it('when hapi refuses a later one of the batch, its message is thrown and the earlier ones are still refused', async function() {
                let m = await kit.start({ attach: { external: true }, opt: { funLog: () => {} }, before: (server) => server.rules((...args) => args[1].path === '/raw' ? { ext: { onPreHandler: { method: ok } } } : null) })
                assert.throws(() => m.gate.route([{ ...raw, path: '/good', gate: 'public' }, { ...raw, gate: 'public' }, { ...raw, gate: 'public' }]), /New route \/raw conflicts with existing \/raw/)
                assert.deepEqual([brief(await m.call('GET', '/good')), brief(await m.call('GET', '/raw'))], ['200 reached', fail(403, 'forbidden', 'undeclared')])
            })

            it('rules that give no ext are accepted', async function() {
                let m = await kit.start({ before: (server) => server.rules(() => ({ tags: ['x'], validate: { query: () => ({ v: 1 }) } })), defs: { ...raw, gate: 'login', handler: (q) => q.query } })
                assert.equal(brief(await m.call('GET', '/raw', { headers: AUTH })), '200 {"v":1}')
            })

        })

        it('an object handler such as directory works and is guarded', async function() {
            let dir = new URL('./tools', import.meta.url)
            let m = await kit.start({
                before: (server) => server.register(inert),
                defs: { method: 'GET', path: '/files/{p*}', gate: 'login', handler: { directory: { path: decodeURIComponent(dir.pathname).replace(/^\/(\w:)/, '$1') } } },
            })
            assert.equal(brief(await m.call('GET', '/files/gateKit.mjs')), F401)
            let r = await m.call('GET', '/files/gateKit.mjs', { headers: AUTH })
            assert.equal(r.status, 200)
            assert.match(r.body, /^import assert/)
            assert.equal(brief(await m.call('GET', '/files/none.txt', { headers: AUTH })), fail(404, 'not found', 'notFound'))
            assert.equal(brief(await m.call('GET', '/files/..%2funit-options.test.mjs', { headers: AUTH })), fail(404, 'not found', 'notFound'))
        })

    })

    describe('routes that bypass the gate', function() {
        let base = { method: 'GET', path: '/a', gate: 'login', handler: ok }

        it('routes registered with server.route or a plugin before the start: the server does not start and all are listed', async function() {
            let after = async (server) => {
                server.route(raw)
                await server.register({ name: 'p', register: (s) => s.route({ ...raw, method: 'POST', path: '/plug', vhost: 'v.test' }) })
            }
            await assert.rejects(kit.start({ defs: base, after }), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (POST /plug vhost v.test, GET /raw)' })
        })

        //[名稱, 加入路由之時機]
        let rows = [
            ['in an own onPreStart after the check', async (m) => {
                m.server.ext('onPreStart', () => m.server.route(raw))
                await m.server.start()
            }],
            ['after initialize', async (m) => {
                await m.server.initialize()
                m.server.route(raw)
                await m.server.start()
            }],
            ['after start', async (m) => {
                await m.server.start()
                m.server.route(raw)
            }],
            ['by a plugin after start', async (m) => {
                await m.server.start()
                await m.server.register({ name: 'p', register: (s) => s.route(raw) })
            }],
        ]
        for (let [name, act] of rows) {
            it(`a route added ${name} answers 403, is logged, and its handler is not run`, async function() {
                let n = 0
                let m = await kit.start({ defs: base, noStart: true })
                let route = raw.handler
                raw.handler = () => ++n
                try {
                    await act(m)
                }
                finally {
                    raw.handler = route
                }
                let r = await call(m.server.info.port, 'GET', '/raw', { headers: AUTH })
                assert.equal(brief(r), fail(403, 'forbidden', 'undeclared'))
                assert.equal(n, 0)
                await until(() => m.results.length > 0 && kit.logs.length > 0)
                assert.deepEqual(m.results, [{ gate: null, kind: 'undeclared', status: 403 }])
                assert.deepEqual(kit.safes(), [{ kind: 'undeclared', reason: 'the route is not declared', reasonCode: 'undeclared', status: 403, route: 'GET /raw' }])
                assert.deepEqual(m.gate.table().map((v) => v.gate), ['login', null])
            })
        }

        it('an error of an undeclared route also uses the reply of the gate', async function() {
            let m = await kit.start({ defs: base })
            m.server.route(raw)
            assert.equal(brief(await m.call('GET', '/raw', { headers: { cookie: 'a="' } })), fail(400, 'bad request', 'badRequest'))
        })

        //copies, 以server.route註冊而沿用關卡路由之設定: [名稱, 由原路由之settings組出設定]; 原路由為/log(login)與/pub(public)
        let copies = [
            ['all settings of a public route', ({ pub }) => ({ ...pub, handler: undefined, vhost: undefined, plugins: undefined, app: undefined })],
            ['all settings of a login route', ({ log }) => ({ ...log, handler: undefined, vhost: undefined, plugins: undefined, app: undefined })],
            ['pre and ext of a public route', ({ pub }) => ({ pre: pub.pre, ext: pub.ext })],
            ['pre and ext of a login route', ({ log }) => ({ pre: log.pre, ext: log.ext })],
            ['pre of a login route with ext of a public route', ({ log, pub }) => ({ pre: log.pre, ext: pub.ext })],
            ['only pre', ({ pub }) => ({ pre: pub.pre })],
            ['only ext', ({ pub }) => ({ ext: pub.ext })],
        ]
        for (let [name, make] of copies) {
            it(`a route of server.route that copies ${name} is not declared`, async function() {
                let n = 0
                let defs = [{ ...base, path: '/log' }, { ...base, path: '/pub', gate: 'public' }]
                let copy = (server) => {
                    let of = (p) => server.table().find((v) => v.path === p).settings
                    server.route({ ...raw, options: make({ log: of('/log'), pub: of('/pub') }), handler: () => ++n })
                }
                await assert.rejects(kit.start({ defs, after: copy }), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /raw)' })

                let m = await kit.start({ defs })
                copy(m.server)
                for (let headers of [{}, AUTH]) {
                    assert.equal(brief(await m.call('GET', '/raw', { headers })), fail(403, 'forbidden', 'undeclared'))
                }
                assert.equal(n, 0)
                assert.deepEqual(m.gate.table().map((v) => [v.path, v.gate]).sort(), [['/log', 'login'], ['/pub', 'public'], ['/raw', null]])
                assert.deepEqual([(await m.call('GET', '/log')).status, brief(await m.call('GET', '/log', { headers: AUTH })), brief(await m.call('GET', '/pub'))], [401, '200 reached', '200 reached'])
            })
        }

        it('on an external server, pre and ext copied from different routes do not run the handler', async function() {
            let n = 0
            let defs = [{ ...base, path: '/log' }, { ...base, path: '/pub', gate: 'public' }]
            let m = await kit.start({ defs, attach: { external: true } })
            let of = (p) => m.server.table().find((v) => v.path === p).settings
            m.server.route({ ...raw, options: { pre: of('/log').pre, ext: of('/pub').ext }, handler: () => ++n })
            kit.logs.length = 0
            assert.equal(brief(await m.call('GET', '/raw')), F500)
            assert.equal(n, 0)
            assert.equal(m.gate.table().find((v) => v.path === '/raw').gate, null)
            assert.deepEqual(kit.safes().map((v) => v.kind), ['handlerError'])
        })

        it('the routes registered before one that hapi refuses are still guarded', async function() {
            let m = await kit.start({ noStart: true })
            assert.throws(() => m.gate.route([base, { ...base, path: '/b', options: { auth: 'nope' } }, { ...base, path: '/c' }]), /Unknown authentication strategy nope/)
            assert.deepEqual(m.gate.table().map((v) => [v.path, v.gate]), [['/a', 'login']])
            await m.server.start()
            assert.equal(brief(await call(m.server.info.port, 'GET', '/a')), F401)
            assert.equal(brief(await call(m.server.info.port, 'GET', '/a', { headers: AUTH })), '200 reached')
        })

        it('a route that an own listener of the route event adds is not declared', async function() {
            let after = (server, gate) => {
                server.events.once('route', () => server.route(raw))
                gate.route({ ...base, path: '/b' })
            }
            await assert.rejects(kit.start({ defs: base, after }), { message: /\(GET \/raw\)$/ })
        })

        //於route事件內複製者, 與本批路由同時出現於server.table(), 其pre[0]亦為本批者; 名稱見copies
        for (let [name, make] of copies) {
            it(`a route that an own listener of the route event adds with ${name} is not declared`, async function() {
                let defs = [{ ...base, path: '/log' }, { ...base, path: '/pub', gate: 'public' }]
                let n = 0
                let start = (attach) => kit.start({
                    attach,
                    defs,
                    before: (server) => server.events.on('route', (route) => {
                        if (route.path === '/pub') { //最後註冊者, 此時/log已在表內
                            let log = server.table().find((v) => v.path === '/log').settings
                            server.route({ ...raw, options: make({ log, pub: route.settings }), handler: () => ++n })
                        }
                    }),
                })
                await assert.rejects(start(), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /raw)' })

                let m = await start({ external: true })
                assert.deepEqual(m.gate.table().map((v) => [v.path, v.gate]).sort(), [['/log', 'login'], ['/pub', 'public'], ['/raw', null]])
                assert.deepEqual([(await m.call('GET', '/log')).status, brief(await m.call('GET', '/log', { headers: AUTH })), brief(await m.call('GET', '/pub'))], [401, '200 reached', '200 reached'])
            })
        }

        it('a server whose start is refused does not start when it is called again', async function() {
            let m = await kit.start({ defs: base, noStart: true })
            m.server.route(raw)
            await assert.rejects(m.server.start(), /^Error: attach: invalid routes: .* \(GET \/raw\)$/)
            for (let k of ['start', 'initialize', 'start']) {
                await assert.rejects(m.server[k](), Error, k)
                assert.deepEqual([m.server.info.started, m.server.listener.listening], [0, false], k)
            }
        })

        it('registering routes one by one does not read the whole table, and leaves no listener', async function() {
            let m = await kit.start({ noStart: true })
            let n = 0
            let table = m.server.table
            m.server.table = (...args) => {
                n++
                return table.apply(m.server, args)
            }
            for (let i = 0; i < 20; i++) {
                m.gate.route({ ...base, path: `/r${i}` })
            }
            assert.throws(() => m.gate.route({ ...base, path: '/r3' }), /conflicts with existing/)
            assert.deepEqual([n, m.server.events.hasListeners('route')], [0, false])
            m.server.table = table
            assert.deepEqual([m.gate.table().length, m.gate.table().every((v) => v.gate === 'login')], [20, true])
        })

        it('changing settings.app or the returned table does not change who can use a route', async function() {
            let m = await kit.start({ opt: { can: ({ name }) => name === 'free' }, defs: { ...base, gate: { can: 'x' } } })
            m.server.table()[0].settings.app = { gate: 'public' }
            assert.throws(() => {
                m.gate.table()[0].gate.can = 'free'
            }, TypeError)
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), F403)
        })

        it('a definition changed after registration does not change who can use the route', async function() {
            let def = { ...base, gate: { can: 'x' } }
            let m = await kit.start({ opt: { can: ({ name }) => name === 'free' }, defs: def })
            def.gate.can = 'free'
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), F403)
        })

        it('gate.route after start registers a guarded route', async function() {
            let m = await kit.start()
            m.gate.route(base)
            assert.equal(brief(await m.call('GET', '/a')), F401)
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), '200 reached')
        })

        it('a second gate on a self-built server prevents the start', async function() {
            let server = kit.newServer()
            await kit.start({ server, defs: base, noStart: true })
            await kit.start({ server, noStart: true })
            await assert.rejects(server.start(), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /a)' })
        })

        describe('two gates on one server', function() {
            //README啟動訊息之第三種原因: [第一個之attach引數, 第二個之attach引數, 啟動訊息所列之路由(可啟動者為空字串)]
            let external = { external: true }
            let rows = {
                'both self-built': [undefined, undefined, 'GET /two'],
                'one self-built, the other external': [undefined, external, 'GET /two'],
                'one external, the other self-built': [external, undefined, 'GET /one'],
                'one self-built that lists the routes of the other in selfGuarded, the other external': [{ selfGuarded: [{ method: 'GET', path: '/two' }] }, external, ''],
                'both external': [external, external, ''],
            }
            for (let [name, [attach1, attach2, names]] of Object.entries(rows)) {
                it(`${name}: ${names === '' ? 'each gate guards its own routes' : 'the server does not start'}`, async function() {
                    let server = kit.newServer()
                    let one = await kit.start({ server, opt: { token: 'aaa' }, attach: attach1, defs: { ...raw, path: '/one', gate: 'login' }, noStart: true })
                    await kit.start({ server, opt: { token: 'bbb' }, attach: attach2, defs: { ...raw, path: '/two', gate: 'login' }, noStart: true })
                    if (names !== '') {
                        await assert.rejects(server.start(), { message: `attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (${names})` })
                        return
                    }
                    await server.start()
                    let ask = async (path, token) => (await call(server.info.port, 'GET', path, { headers: token === '' ? {} : { authorization: `Bearer ${token}` } })).status
                    let got = []
                    for (let path of ['/one', '/two']) {
                        for (let token of ['aaa', 'bbb', '']) {
                            got.push([path, token, await ask(path, token)])
                        }
                    }
                    assert.deepEqual(got, [['/one', 'aaa', 200], ['/one', 'bbb', 401], ['/one', '', 401], ['/two', 'aaa', 401], ['/two', 'bbb', 200], ['/two', '', 401]])

                    //未知路徑與預檢只有自建者保護
                    let origin = { 'origin': 'https://a.b', 'access-control-request-method': 'GET' }
                    let isGuarded = attach1 !== external
                    let unknown = await call(server.info.port, 'GET', '/nope')
                    assert.equal(brief(unknown), isGuarded ? F404 : '404 {"statusCode":404,"error":"Not Found","message":"Not Found"}')
                    let preflight = await call(server.info.port, 'OPTIONS', '/one', { headers: origin })
                    assert.equal(preflight.status, isGuarded ? 403 : 404)
                    assert.deepEqual(one.gate.table().map((v) => [v.path, v.gate]).sort(), [['/one', 'login'], ['/two', isGuarded ? 'selfGuarded' : null]])
                })
            }
        })

        it('a started or initialized server is refused', async function() {
            let message = 'attach: invalid server: must be a hapi server that is not started'
            let server = kit.newServer()
            await server.initialize()
            await assert.rejects(kit.start({ server }), { message })
            await server.start()
            await assert.rejects(kit.start({ server }), { message })
            let r = await call(server.info.port, 'GET', '/x')
            assert.equal(brief(r), '404 {"statusCode":404,"error":"Not Found","message":"Not Found"}')
        })

        it('a server that is stopped and started again is checked again', async function() {
            let m = await kit.start({ defs: base })
            await m.server.stop()
            m.server.route(raw)
            await assert.rejects(m.server.start(), /invalid routes: .* \(GET \/raw\)$/)
        })

    })

    describe('selfGuarded', function() {
        let main = { method: 'POST', path: '/api/main', handler: () => 'self' }

        it('a listed route is served without verification, but Host and Origin are checked', async function() {
            let m = await kit.start({ defs: { ...raw, gate: 'login' }, attach: { selfGuarded: [{ method: 'post', path: '/api/main' }] }, before: (s) => s.route(main) })
            assert.equal(brief(await m.call('POST', '/api/main')), '200 self')
            assert.equal(brief(await m.call('POST', '/api/main', { headers: { origin: 'https://a.b' } })), fail(403, 'forbidden origin', 'badOrigin'))
            assert.deepEqual(m.gate.table().map((v) => [v.path, v.gate]).sort(), [['/api/main', 'selfGuarded'], ['/raw', 'login']])
            assert.deepEqual(m.results, [{ gate: 'selfGuarded', kind: '', status: 200 }, { gate: null, kind: 'badOrigin', status: 403 }])
        })

        it('its errors keep the shape of the route', async function() {
            let route = {
                ...main,
                handler: () => {
                    throw new Error('x')
                },
            }
            let m = await kit.start({ attach: { selfGuarded: [{ method: 'POST', path: '/api/main' }] }, before: (s) => s.route(route) })
            assert.equal(brief(await m.call('POST', '/api/main')), '500 {"statusCode":500,"error":"Internal Server Error","message":"An internal server error occurred"}')
        })

        it('a listed route that is not registered prevents the start, and all are listed', async function() {
            await assert.rejects(kit.start({ attach: { selfGuarded: [{ method: 'GET', path: '/c' }, { method: 'POST', path: '/api/main' }, { method: 'POST', path: '/d', vhost: 'A.b' }] }, before: (s) => s.route(main) }), { message: 'attach: invalid opt.selfGuarded of gate.attach: must be registered routes (GET /c, POST /d vhost A.b)' })
            await assert.rejects(kit.start({ attach: { selfGuarded: [{ method: 'GET', path: '/c' }] } }), { message: 'attach: invalid opt.selfGuarded of gate.attach: must be registered routes (GET /c)' })
        })

        it('the same path on another vhost is not covered', async function() {
            let before = (s) => {
                s.route(main)
                s.route({ ...main, vhost: 'other.test' })
            }
            await assert.rejects(kit.start({ attach: { selfGuarded: [{ method: 'POST', path: '/api/main' }] }, before }), /must be registered with gate\.route or listed in opt\.selfGuarded of gate\.attach, use opt\.external for a server of others \(POST \/api\/main vhost other\.test\)$/)
        })

        it('several vhosts are compared without order', async function() {
            let m = await kit.start({ attach: { selfGuarded: [{ method: 'POST', path: '/api/main', vhost: ['b.test', 'A.test'] }] }, before: (s) => s.route({ ...main, vhost: ['A.test', 'b.test'] }) })
            assert.deepEqual(m.gate.table(), [{ method: 'POST', path: '/api/main', vhost: 'A.test,b.test', gate: 'selfGuarded' }])
        })

        it('a vhost that differs only in case is another route of hapi and is not covered', async function() {
            let attach = { selfGuarded: [{ method: 'POST', path: '/api/main', vhost: 'api.test' }] }
            let one = { ...main, vhost: 'api.test' }
            let n = 0
            let two = { ...main, vhost: 'API.test', handler: () => ++n }
            await assert.rejects(kit.start({ attach, before: (s) => s.route([one, two]) }), { message: 'attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (POST /api/main vhost API.test)' })
            await assert.rejects(kit.start({ attach, before: (s) => s.route(two) }), { message: /\(POST \/api\/main vhost API\.test\)$/ })

            let m = await kit.start({ attach, before: (s) => s.route(one) })
            m.server.route(two)
            assert.equal(brief(await m.call('POST', '/api/main', { headers: { host: 'api.test' } })), '200 self')
            assert.equal(brief(await m.call('POST', '/api/main', { headers: { host: 'API.test' } })), fail(403, 'forbidden', 'undeclared'))
            assert.equal(n, 0)
            assert.deepEqual(m.gate.table().map((v) => [v.vhost, v.gate]).sort(), [['API.test', null], ['api.test', 'selfGuarded']])
        })

        it('changing the given list later has no effect', async function() {
            let selfGuarded = [{ method: 'POST', path: '/api/main' }]
            let m = await kit.start({ attach: { selfGuarded }, before: (s) => s.route(main) })
            selfGuarded[0].path = '/raw'
            selfGuarded.push({ method: 'GET', path: '/raw' })
            m.server.route(raw)
            assert.equal(brief(await m.call('GET', '/raw')), fail(403, 'forbidden', 'undeclared'))
        })

    })

    describe('an external server', function() {

        it('only the routes of the gate are guarded; the others keep their own behavior', async function() {
            let after = (s) => {
                s.route(raw)
                s.route({
                    method: 'GET',
                    path: '/boom',
                    handler: () => {
                        throw new Error('x')
                    },
                })
            }
            let m = await kit.start({ defs: { ...raw, path: '/a', gate: 'login' }, attach: { external: true }, after })
            assert.equal(brief(await m.call('GET', '/a')), F401)
            assert.equal(brief(await m.call('GET', '/a', { headers: AUTH })), '200 reached')
            assert.equal(brief(await m.call('GET', '/raw')), '200 reached')
            assert.match(brief(await m.call('GET', '/boom')), /^500 \{"statusCode":500/)
            assert.equal(brief(await m.call('GET', '/nope')), '404 {"statusCode":404,"error":"Not Found","message":"Not Found"}')
            assert.deepEqual(m.gate.table().map((v) => [v.path, v.gate]).sort(), [['/a', 'login'], ['/boom', null], ['/raw', null]])
            assert.deepEqual(kit.texts(), ['[w-serv-gate] the gate only guards its own routes on the given server'])
            assert.equal(kit.logs[0].level, 'warn')
        })

        it('the only server extension added is the one for request targets without a path', async function() {
            let seen = []
            let server = kit.newServer()
            let ext = server.ext
            server.ext = function (...args) {
                seen.push(args[0])
                return ext.apply(this, args)
            }
            await kit.start({ server, attach: { external: true }, noStart: true })
            assert.deepEqual(seen, ['onRequest'])
            seen.length = 0
            server = kit.newServer()
            ext = server.ext
            server.ext = function (...args) {
                seen.push(args[0])
                return ext.apply(this, args)
            }
            await kit.start({ server, noStart: true })
            assert.deepEqual(seen.sort(), ['onPreAuth', 'onPreResponse', 'onPreStart', 'onRequest'])
        })

        it('a started server is accepted, and several gates do not affect each other', async function() {
            let server = kit.newServer()
            server.route({ method: 'GET', path: '/theirs', handler: () => 'theirs' })
            await server.start()
            let a = await kit.start({ server, opt: { token: 'aaa' }, attach: { external: true }, defs: { ...raw, path: '/a', gate: 'login' }, noStart: true })
            await kit.start({ server, opt: { token: 'bbb', toReply: ({ msg }) => ({ no: msg }) }, attach: { external: true }, defs: { ...raw, path: '/b', gate: 'login' }, noStart: true })
            let ask = async (path, token) => brief(await a.call('GET', path, { headers: { authorization: `Bearer ${token}` } }))
            assert.deepEqual([await ask('/theirs', ''), await ask('/a', 'aaa'), await ask('/a', 'bbb'), await ask('/b', 'bbb'), await ask('/b', 'aaa')],
                ['200 theirs', '200 reached', F401, '200 reached', '401 {"no":"unauthorized"}'])
        })

        it('a plugin can attach with the server given to it, and its prefix is kept', async function() {
            let server = kit.newServer()
            let table
            await server.register({
                name: 'p',
                register: async (s) => {
                    let m = await kit.start({ server: s, attach: { external: true }, defs: { ...raw, path: '/a', gate: 'login' }, noStart: true })
                    table = m.gate.table
                },
            }, { routes: { prefix: '/x' } })
            await server.start()
            assert.deepEqual(table(), [{ method: 'GET', path: '/x/a', vhost: '', gate: 'login' }])
            assert.equal(brief(await call(server.info.port, 'GET', '/x/a')), F401)
            assert.equal(brief(await call(server.info.port, 'GET', '/x/a', { headers: AUTH })), '200 reached')
        })

        it('every route of a plugin is declared, whatever its prefix, vhost and methods are', async function() {
            let defs = [
                { ...raw, path: '/', gate: 'login' },
                { ...raw, method: ['get', 'POST'], path: '/a', gate: 'public' },
                { ...raw, method: '*', path: '/b/{p*}', vhost: ['w.test', 'V.test'], gate: 'login' },
            ]
            let rows = {
                'no option': [{}, ['/', '/a', '/a', '/b/{p*}'], ''],
                'a prefix': [{ prefix: '/x' }, ['/x', '/x/a', '/x/a', '/x/b/{p*}'], ''],
                'a vhost': [{ vhost: 'p.test' }, ['/', '/a', '/a', '/b/{p*}'], 'p.test'],
                'both': [{ prefix: '/x', vhost: ['q.test', 'p.test'] }, ['/x', '/x/a', '/x/a', '/x/b/{p*}'], 'p.test,q.test'],
            }
            for (let [name, [routes, paths, vhost]] of Object.entries(rows)) {
                let server = kit.newServer()
                let m
                await server.register({
                    name: 'p',
                    register: async (s) => {
                        m = await kit.start({ server: s, defs, noStart: true })
                    },
                }, { routes })
                await server.start()
                let list = m.gate.table().map((v) => [v.method, v.path, v.vhost, v.gate]).sort((a, b) => a.join() < b.join() ? -1 : 1)
                assert.deepEqual(list, [
                    ['*', paths[3], vhost || 'V.test,w.test', 'login'],
                    ['GET', paths[0], vhost, 'login'],
                    ['GET', paths[1], vhost, 'public'],
                    ['POST', paths[2], vhost, 'public'],
                ], name)
            }
        })

    })

    describe('usePublic', function() {

        it('login routes are open, { can } is still asked, and attach shows what to set', async function() {
            let m = await kit.start({
                opt: { usePublic: true, nameVerify: 'opt.authenticate', tag: 'w-x', can: ({ name }) => name === 'on' },
                defs: [{ ...raw, gate: 'login' }, { ...raw, path: '/on', gate: { can: 'on' } }, { ...raw, path: '/off', gate: { can: 'off' } }],
            })
            assert.equal(brief(await m.call('GET', '/raw')), '200 reached')
            assert.equal(brief(await m.call('GET', '/on')), '200 reached')
            assert.equal(brief(await m.call('GET', '/off')), F403)
            assert.deepEqual(kit.texts(), ['[w-x] no verification is set, anyone who can connect can use this service; set opt.authenticate to require it'])
            assert.equal(kit.logs[0].level, 'warn')
        })

        it('both notices are shown for an external server and go to funLog when it is given', async function() {
            let seen = []
            await kit.start({ opt: { usePublic: true, funLog: (...args) => seen.push(args) }, attach: { external: true } })
            assert.deepEqual(seen.map((v) => v[0]), [
                '[w-serv-gate] no verification is set, anyone who can connect can use this service; set opt.token or opt.verify to require it',
                '[w-serv-gate] the gate only guards its own routes on the given server',
            ])
            assert.deepEqual(seen.map((v) => v[1]), [{ reasonCode: 'noVerification' }, { reasonCode: 'externalOnly' }]) //第二引數恆為物件, 可直接取其各鍵
            assert.deepEqual(kit.texts(), [])
        })

        it('no notice is shown when verification is set', async function() {
            await kit.start({ defs: { ...raw, gate: 'login' } })
            assert.deepEqual(kit.texts(), [])
        })

    })

    describe('several gates of the same process', function() {

        it('a token of one server is not accepted by another', async function() {
            let a = await kit.start({ defs: { ...raw, method: 'POST', gate: 'login' } })
            let b = await kit.start({ opt: { token: 'other' }, defs: { ...raw, method: 'POST', gate: 'login' } })
            assert.equal(brief(await a.call('POST', '/raw', { headers: { ...AUTH, ...BIN_TYPE } })), '200 reached')
            assert.equal(brief(await b.call('POST', '/raw', { headers: { authorization: `Bearer ${TOKEN}` } })), F401)
        })

    })

})
