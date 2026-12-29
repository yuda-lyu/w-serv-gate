import assert from 'assert/strict'
import Hapi from '@hapi/hapi'
import createServGate from '../src/createServGate.mjs'
import { throwsWith } from './tools/gateKit.mjs'


//規格2.1、2.4、2.5: 選項與引數之檢測, 訊息逐字相符且不含輸入值


let KEYS = 'token, verify, can, usePublic, nameVerify, nameExternal, nameSelfGuarded, tokenHeader, checkTimeoutMs, allowedHosts, allowedOrigins, toReply, tag, funLog, logDetail'
let SECRET = 'secret-value'
let ok = () => true
let throwing = (key) => Object.defineProperty({}, key, {
    enumerable: true,
    get() {
        throw new Error(SECRET)
    },
})


describe('unit-options', function() {

    describe('createServGate: strict keys', function() {

        //[鍵, 規定文字, 無效值]
        let rows = [
            ['token', 'a string of 1 to 4096 visible ASCII characters without spaces', ['', ' ', 'a b', 'a\n', '權杖', 'x'.repeat(4097), 123, {}, ['a'], true]],
            ['verify', 'a function', ['x', 1, {}, true]],
            ['can', 'a function', ['x', 1, {}, false]],
            ['usePublic', 'a boolean', ['true', 1, 0, '', {}]],
            ['tokenHeader', 'an HTTP header name', ['', 'a b', 'x:y', 'x\n', '標頭', 5, ['x-a']]],
            ['allowedHosts', 'a non-empty array of host names', [[], 'a.b', [''], ['a.b', 5], ['http://a.b'], ['a b'], ['*.a.b'], ['a.b:123456'], [undefined], [' a.b'], ['[:::::]'], ['[1.2.3.4]'], ['[::1'], ['a.b:65536'], ['1.2.3.4.5'], ['999.1.1.1'], {}, new Array(1)]],
            ['allowedOrigins', '\'*\' or an array of \'self\' and origins like https://a.b:8080', ['https://a.b', 'self', ['*'], ['null'], ['https://a.b/'], ['https://a.b/x'], ['https://*.a.b'], ['http://a b'], ['HTTPS://A.B'], ['https://a.b:443'], [5], {}, true, new Array(1), ['app://'], ['app://main/'], ['app://main/x'], ['App://main'], ['app://Main'], ['app://*'], ['app://a@main'], ['app://main:99999'], ['app://main:'], ['app:main'], ['app'], ['//main'], ['1app://main'], ['app://main\n'], ['app://主機'], ['file://'], ['file://a'], ['blob://a'], ['data://a'], ['about://a'], ['javascript://a']]],
        ]
        for (let [key, desc, bads] of rows) {
            it(`${key}: an invalid value throws the fixed message without the value`, function() {
                let base = key === 'token' || key === 'verify' || key === 'usePublic' ? {} : { token: 'a' }
                for (let v of bads) {
                    throwsWith(() => createServGate({ ...base, [key]: v }), `createServGate: invalid opt.${key}: must be ${desc}`)
                }
            })
            it(`${key}: a throwing getter throws the fixed message without the thrown text`, function() {
                let opt = Object.defineProperties(key === 'token' ? {} : { token: 'a' }, Object.getOwnPropertyDescriptors(throwing(key)))
                throwsWith(() => createServGate(opt), `createServGate: invalid opt.${key}: must be ${desc}`)
            })
            it(`${key}: undefined and null mean not given`, function() {
                for (let v of [undefined, null]) {
                    let base = key === 'token' ? { verify: ok } : { token: 'a' }
                    assert.equal(typeof createServGate({ ...base, [key]: v }).attach, 'function')
                }
            })
        }

        it('valid values are accepted at their boundaries', function() {
            let goods = [
                { token: 'x' },
                { token: '!~'.repeat(2048) },
                { verify: async () => true },
                { usePublic: true },
                { usePublic: false, token: 'a' },
                { token: 'a', tokenHeader: 'X_Api.Token' },
                { token: 'a', allowedHosts: ['a.b', '127.0.0.1:8080', '[::1]:80', 'A_b-c', 'a.b:65535', '[0:0:0:0:0:0:0:2]'] },
                { token: 'a', allowedOrigins: '*' },
                { token: 'a', allowedOrigins: [] },
                { token: 'a', allowedOrigins: ['https://a.b:8080', 'http://127.0.0.1', 'http://[::1]:3000'] },
                { token: 'a', allowedOrigins: ['self', 'https://a.b'], allowedHosts: ['a.b'] },
                { token: 'a', allowedOrigins: ['app://main', 'app://.', 'capacitor://localhost', 'ionic://localhost:8100', 'x-my.app+1://a_b-c', 'chrome-extension://abcdefghijklmnop'] },
            ]
            for (let opt of goods) {
                assert.equal(typeof createServGate(opt).attach, 'function', JSON.stringify(opt))
            }
        })

    })

    describe('createServGate: loose keys', function() {

        it('an invalid value of nameVerify, nameExternal, nameSelfGuarded, checkTimeoutMs, toReply, tag, funLog and logDetail does not throw', function() {
            let rows = {
                nameVerify: ['', 5, {}],
                nameExternal: ['', 5, {}],
                nameSelfGuarded: ['', 5, {}],
                checkTimeoutMs: [0, -1, 1.5, NaN, Infinity, 'x', '', 2147483648, {}],
                toReply: ['x', {}, 1],
                tag: ['', 5, {}],
                funLog: ['x', {}, 1],
                logDetail: ['true', 1, {}],
            }
            for (let [key, vs] of Object.entries(rows)) {
                for (let v of [undefined, null, ...vs]) {
                    assert.equal(typeof createServGate({ token: 'a', [key]: v }).attach, 'function', key)
                }
                let opt = Object.defineProperties({ token: 'a' }, Object.getOwnPropertyDescriptors(throwing(key)))
                assert.equal(typeof createServGate(opt).attach, 'function', key)
            }
        })

    })

    describe('createServGate: the option object and cross-key rules', function() {

        it('opt must be a plain object', function() {
            let revoked = Proxy.revocable({}, {})
            revoked.revoke()
            for (let v of [[], 'x', 5, true, ok, new Map(), Object.create({ token: 'a' }), revoked.proxy]) {
                throwsWith(() => createServGate(v), 'createServGate: invalid opt: must be a readable object')
            }
        })

        it('an unknown key is refused, and the key name is not repeated', function() {
            for (let k of ['allowedHost', 'debug', 'cors', SECRET]) {
                throwsWith(() => createServGate({ token: 'a', [k]: ['x'] }), `createServGate: invalid opt: must only have keys ${KEYS}`)
            }
        })

        it('keys that can not be listed are refused with the fixed message', function() {
            let opt = new Proxy({ token: 'a' }, {
                ownKeys() {
                    throw new Error(SECRET)
                },
            })
            throwsWith(() => createServGate(opt), `createServGate: invalid opt: must only have keys ${KEYS}`)
        })

        it('all the options are read before the first one is checked', function() {
            //檢測之值即使用之值: 檢測期間對選項物件之改動不影響結果
            let reads = []
            let opt = new Proxy({ token: '' }, {
                getOwnPropertyDescriptor(target, key) {
                    reads.push(key)
                    return Reflect.getOwnPropertyDescriptor(target, key)
                },
            })
            throwsWith(() => createServGate(opt), 'createServGate: invalid opt.token: must be a string of 1 to 4096 visible ASCII characters without spaces')
            assert.deepEqual(KEYS.split(', ').filter((k) => !reads.includes(k)), [])
        })

        it('one of token, verify and usePublic: true must be given', function() {
            for (let opt of [undefined, null, {}, { usePublic: false }, { token: undefined, verify: null }, { can: ok }]) {
                throwsWith(() => createServGate(opt), 'createServGate: invalid opt.token: must be given unless opt.verify is given or opt.usePublic is true')
            }
        })

        it('token and verify must not be given together', function() {
            throwsWith(() => createServGate({ token: 'a', verify: ok }), 'createServGate: invalid opt.verify: must not be used together with opt.token')
            throwsWith(() => createServGate({ token: 'a', verify: ok, usePublic: true }), 'createServGate: invalid opt.verify: must not be used together with opt.token')
        })

        it('usePublic: true must not be given together with token or verify', function() {
            for (let opt of [{ token: 'a' }, { verify: ok }]) {
                throwsWith(() => createServGate({ ...opt, usePublic: true }), 'createServGate: invalid opt.usePublic: must not be used together with opt.token or opt.verify')
            }
        })

        it('allowedOrigins with \'self\' needs allowedHosts', function() {
            throwsWith(() => createServGate({ token: 'a', allowedOrigins: ['https://a.b', 'self'] }), 'createServGate: invalid opt.allowedHosts: must be given when opt.allowedOrigins has \'self\'')
        })

        it('each key is read once', function() {
            let given = { token: 'a', can: ok, allowedHosts: ['a.b'], allowedOrigins: ['self'], tokenHeader: 'x-a', usePublic: false, nameVerify: 'opt.a', checkTimeoutMs: 5, toReply: ok, tag: 'w-x', funLog: ok, logDetail: true }
            let counts = Object.fromEntries(KEYS.split(', ').map((k) => [k, 0]))
            let opt = {}
            for (let k of Object.keys(counts)) {
                Object.defineProperty(opt, k, {
                    enumerable: true,
                    get() {
                        counts[k]++
                        return given[k] //verify不可與token並給, 故為undefined
                    },
                })
            }
            createServGate(opt)
            assert.deepEqual(counts, Object.fromEntries(KEYS.split(', ').map((k) => [k, 1])))
        })

        it('a second argument is ignored: the body limits are not a public option', function() {
            assert.equal(createServGate.length, 1)
            let gate = createServGate({ token: 'a' }, { grace: 1, special: 1, discard: 1 })
            assert.deepEqual(Object.keys(gate), ['attach', 'route', 'check', 'table', 'tokenOf', 'resultOf', 'genFail', 'log'])
        })

    })

    describe('attach: arguments', function() {

        it('server must be a hapi server', function() {
            let s = Hapi.server()
            let hostile = new Proxy({}, {
                get() {
                    throw new Error(SECRET)
                },
            })
            let fakes = [
                undefined, null, 5, {}, { route: ok }, { route: ok, ext: ok }, hostile,
                { route: ok, ext: ok, table: ok },
                { route: ok, ext: ok, table: ok, info: s.info },
                { route: ok, ext: ok, table: ok, settings: s.settings },
                { route: ok, ext: ok, info: s.info, settings: s.settings },
                { route: ok, table: ok, info: s.info, settings: s.settings },
                { ext: ok, table: ok, info: s.info, settings: s.settings },
                { route: ok, ext: ok, table: ok, info: s.info, settings: s.settings, events: { on: ok } },
                { route: ok, ext: ok, table: ok, info: s.info, settings: s.settings, events: { removeListener: ok } },
            ]
            for (let v of fakes) {
                throwsWith(() => createServGate({ token: 'a' }).attach(v), 'attach: invalid server: must be a hapi server')
            }
        })

        it('external must be a boolean', function() {
            for (let v of [1, 'true', {}]) {
                throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), { external: v }), 'attach: invalid opt.external: must be a boolean')
            }
        })

        it('selfGuarded must be an array of { method, path, vhost }', function() {
            let item = { method: 'GET', path: '/a' }
            let bads = [
                {}, 'x', [5], [null], [{ method: 'GET' }], [{ path: '/a' }], [{ method: '', path: '/a' }], [{ method: 'GET', path: 5 }],
                [{ ...item, vhost: '' }], [{ ...item, vhost: [] }], [{ ...item, vhost: ['a', 5] }], [{ ...item, vhost: 5 }], [{ ...item, vhost: null }],
                [{ ...item, gate: 'public' }], [item, [item]], new Array(1),
            ]
            for (let v of bads) {
                throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), { selfGuarded: v }), 'attach: invalid opt.selfGuarded: must be an array of { method, path, vhost }')
            }
        })

        it('vhost of selfGuarded is a name or an array of at least one name', function() {
            for (let vhost of [undefined, 'a.test', ['a.test'], ['a.test', 'b.test']]) {
                let selfGuarded = [{ method: 'GET', path: '/a', vhost }]
                assert.equal(createServGate({ token: 'a' }).attach(Hapi.server(), { selfGuarded }), undefined)
            }
        })

        it('external and selfGuarded must not be given together', function() {
            let gate = createServGate({ token: 'a' })
            throwsWith(() => gate.attach(Hapi.server(), { external: true, selfGuarded: [{ method: 'GET', path: '/a' }] }), 'attach: invalid opt.selfGuarded: must not be used together with opt.external')
        })

        it('the options must be a plain object', function() {
            throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), [true]), 'attach: invalid opt: must be a readable object')
        })

        it('an unknown key is refused, and the key name is not repeated', function() {
            let message = 'attach: invalid opt: must only have keys external, selfGuarded'
            for (let k of ['extenal', 'selfguarded', 'token', SECRET]) {
                throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), { [k]: true }), message)
                throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), { external: true, [k]: undefined }), message)
            }
            let opt = new Proxy({}, {
                ownKeys() {
                    throw new Error(SECRET)
                },
            })
            throwsWith(() => createServGate({ token: 'a' }).attach(Hapi.server(), opt), message)
            for (let v of [undefined, null, {}]) {
                assert.equal(createServGate({ token: 'a' }).attach(Hapi.server(), v), undefined)
            }
        })

        it('the server must not have default route extensions used by the gate', function() {
            for (let k of ['onPreAuth', 'onPreResponse', 'onPostResponse']) {
                for (let external of [false, true]) {
                    let server = Hapi.server({ routes: { ext: { [k]: { method: ok } } } })
                    throwsWith(() => createServGate({ token: 'a' }).attach(server, { external }), 'attach: invalid server: must not have routes.ext.onPreAuth, routes.ext.onPreResponse or routes.ext.onPostResponse, use server.ext')
                }
            }
        })

        it('a server default of another extension point is accepted', function() {
            let server = Hapi.server({ routes: { ext: { onPreHandler: { method: (req, h) => h.continue } } } })
            assert.equal(createServGate({ token: 'a' }).attach(server), undefined)
        })

        it('nameExternal and nameSelfGuarded are used in all the messages of attach', async function() {
            let given = { nameExternal: 'opt.server', nameSelfGuarded: 'opt.external.routes $&' } //置換只做一次, 名稱內之文字原樣呈現
            let item = { method: 'GET', path: '/opt.external' }
            let attach = async (names, opt, setup = () => {}) => {
                let server = Hapi.server()
                try {
                    createServGate({ token: 'a', ...names }).attach(server, opt)
                    setup(server)
                    await server.initialize()
                }
                catch (err) {
                    return err.message
                }
            }
            //[attach之選項, 註冊路由, 未給名稱之訊息, 給了兩個名稱之訊息, 只給nameExternal之訊息]
            let own = (server) => server.route({ ...item, handler: ok })
            let rows = [
                [{ external: 1 }, undefined, 'invalid opt.external: must be a boolean', 'invalid opt.server: must be a boolean', 'invalid opt.server: must be a boolean'],
                [{ selfGuarded: 1 }, undefined, 'invalid opt.selfGuarded: must be an array of { method, path, vhost }', 'invalid opt.external.routes $&: must be an array of { method, path, vhost }', 'invalid opt.selfGuarded: must be an array of { method, path, vhost }'],
                [{ external: true, selfGuarded: [item] }, undefined, 'invalid opt.selfGuarded: must not be used together with opt.external', 'invalid opt.external.routes $&: must not be used together with opt.server', 'invalid opt.selfGuarded: must not be used together with opt.server'],
                [{}, own, 'invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /opt.external)', 'invalid routes: must be registered with gate.route or listed in opt.external.routes $&, use opt.server for a server of others (GET /opt.external)', 'invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.server for a server of others (GET /opt.external)'],
                [{ selfGuarded: [item] }, undefined, 'invalid opt.selfGuarded of gate.attach: must be registered routes (GET /opt.external)', 'invalid opt.external.routes $&: must be registered routes (GET /opt.external)', 'invalid opt.selfGuarded of gate.attach: must be registered routes (GET /opt.external)'],
                [{ x: 1 }, undefined, 'invalid opt: must only have keys external, selfGuarded', 'invalid opt: must only have keys external, selfGuarded', 'invalid opt: must only have keys external, selfGuarded'],
            ]
            for (let [opt, setup, ...messages] of rows) {
                let outs = []
                for (let names of [{}, given, { nameExternal: given.nameExternal }]) {
                    outs.push(await attach(names, opt, setup))
                }
                assert.deepEqual(outs, messages.map((v) => `attach: ${v}`))
            }
        })

        it('a failed attach leaves the gate and the server unchanged', function() {
            let gate = createServGate({ token: 'a' })
            let server = Hapi.server()
            throwsWith(() => gate.attach(server, { external: 'x' }), 'attach: invalid opt.external: must be a boolean')
            throwsWith(() => gate.table(), 'table: the gate must be attached to a server before gate.table')
            gate.attach(server, { external: null, selfGuarded: undefined })
            assert.deepEqual(gate.table(), [])
        })

        it('a gate is attached once', function() {
            let gate = createServGate({ token: 'a' })
            gate.attach(Hapi.server())
            throwsWith(() => gate.attach(Hapi.server()), 'attach: the gate is already attached to a server')
        })

        it('route and table before attach throw', function() {
            let gate = createServGate({ token: 'a' })
            throwsWith(() => gate.route([]), 'route: the gate must be attached to a server before gate.route')
            throwsWith(() => gate.table(), 'table: the gate must be attached to a server before gate.table')
        })

    })

    describe('genFail: arguments', function() {
        let { genFail } = createServGate({ token: 'a' })

        it('kind', function() {
            for (let v of [undefined, '', 'a b', '1a', '_a', 'a-b', 'a\n', 'x'.repeat(65), 5]) {
                throwsWith(() => genFail(v, 400, 'm'), 'genFail: invalid kind: must be a name of 1 to 64 letters, digits or underscores')
            }
            for (let v of ['a', 'CHROME_NOT_OPEN', 'a1', 'x'.repeat(64)]) {
                assert.ok(genFail(v, 400, 'm') instanceof Error)
            }
        })

        it('status', function() {
            for (let v of [undefined, 200, 399, 600, 400.5, '400', NaN]) {
                throwsWith(() => genFail('a', v, 'm'), 'genFail: invalid status: must be an integer from 400 to 599')
            }
            for (let v of [400, 599]) {
                assert.ok(genFail('a', v, 'm') instanceof Error)
            }
        })

        it('msg', function() {
            for (let v of [undefined, '', 5, {}]) {
                throwsWith(() => genFail('a', 400, v), 'genFail: invalid msg: must be a non-empty string')
            }
            assert.equal(genFail('a', 400, 'the text').message, 'the text')
        })

        it('data that is not a plain object is ignored, and debug says so with the name of this package', function() {
            let seen = []
            assert.ok(genFail('a', 400, 'm', { data: [1], debug: true, funLog: (msg) => seen.push(msg) }) instanceof Error)
            assert.equal(seen.length, 1)
            assert.ok(seen[0].startsWith('[w-serv-gate] invalid opt.data: '), seen[0])
        })

    })

})
