import assert from 'assert/strict'
import http from 'http'
import Boom from '@hapi/boom'
import { AUTH, F401, F403, F404, F500, JSON_TYPE, brief, call2, fail, genH2, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第5.1節: 處理函數、pre、ext、failAction拋出或回傳之失敗; 2.5: genFail與resultOf; 第6節: 回覆形狀
//各案皆斷言例外之文字(SECRET)不出現於回覆與預設紀錄
/* eslint no-throw-literal: 0 -- 刻意拋出非Error之值 */


let SECRET = 'secret-text'
let F400 = fail(400, 'bad request', 'badRequest')
let F503 = fail(503, 'service unavailable', 'unavailable')
let ok = () => 'reached'
let circ = () => {
    let o = {}
    o.o = o
    return o
}


//Item與items, pre與ext之一個項目除純物件外之形式: hapi不分是否為純物件, 亦讀取原型上之鍵
class Item {
    constructor(o) {
        Object.assign(this, o)
    }
}
let items = {
    'as an object of a class': (o) => new Item(o),
    'as an object that inherits its keys': (o) => Object.create(o),
}


describe('api-handler', function() {
    let kit = useKit()

    //noSecret, 回覆(本體與標頭)與主控台皆不含例外文字
    let noSecret = (r) => {
        assert.equal(JSON.stringify([r.body, r.headers]).includes(SECRET), false, 'the reply has the error text')
        assert.equal(kit.texts().join().includes(SECRET), false, 'the log has the error text')
    }

    describe('unexpected errors of the handler', function() {
        let rows = {
            'throws': () => {
                throw new Error(SECRET)
            },
            'reads a property of undefined': (q) => q.nope.x,
            'throws a string': () => {
                throw SECRET
            },
            'throws null': () => {
                throw null
            },
            'throws undefined': () => {
                throw undefined
            },
            'throws an object': () => {
                throw { message: SECRET }
            },
            'throws an object with a throwing getter': () => {
                throw Object.defineProperty(new Error(SECRET), 'message', {
                    get() {
                        throw new Error(SECRET)
                    }
                })
            },
            'throws a frozen error': () => {
                throw Object.freeze(new Error(SECRET))
            },
            'rejects': () => Promise.reject(new Error(SECRET)),
            'returns undefined': () => undefined,
            'returns an Error': () => new Error(SECRET),
            'returns a symbol': () => Symbol(SECRET),
            'returns h.abandon': (q, h) => h.abandon,
            'returns h.close': (q, h) => h.close,
            'returns a promise of h.abandon': async (q, h) => h.abandon,
            'throws a Boom of 500': () => {
                throw Boom.badImplementation(SECRET)
            },
            'throws a Boom of 502': () => {
                throw Boom.badGateway(SECRET)
            },
            'throws a Boom of 504': () => {
                throw Boom.gatewayTimeout(SECRET)
            },
            'throws an object like Boom with status 200': () => {
                throw Object.assign(new Error(SECRET), { isBoom: true, output: { statusCode: 200, payload: { message: SECRET }, headers: { 'x-a': SECRET } } })
            },
            'throws an object like Boom without output': () => {
                throw Object.assign(new Error(SECRET), { isBoom: true })
            },
            'throws an object like the one of genFail': () => {
                throw Object.assign(new Error(SECRET), { kind: 'x', status: 400, msg: SECRET })
            },
        }
        for (let [name, fun] of Object.entries(rows)) {
            it(`${name}: 500 handlerError`, async function() {
                let r = await kit.one(fun)
                assert.deepEqual([brief(r), r.n, r.result], [F500, 1, { gate: 'login', kind: 'handlerError', status: 500 }])
                assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason, v.status, v.route]), [['handlerError', 'thrown', 500, 'GET /a']])
                assert.equal(kit.logs[0].level, 'error')
                noSecret(r)
            })
        }

        it('h.continue is what hapi turns into null', async function() {
            assert.equal(brief(await kit.one((q, h) => h.continue)), '204')
        })

        it('the connection is kept', async function() {
            let r = await kit.one(rows.throws, { req: { headers: { ...AUTH, connection: 'keep-alive' } } })
            assert.equal(r.headers.connection, 'keep-alive')
        })

    })

    describe('errors of pre, ext and failAction', function() {
        let bads = {
            'throws': () => {
                throw new Error(SECRET)
            },
            'rejects': async () => {
                throw new Error(SECRET)
            },
            'returns a symbol': () => Symbol('x'),
            'returns h.abandon': (q, h) => h.abandon,
            'returns h.close': async (q, h) => h.close,
        }
        let places = {
            'pre': (method) => ({ pre: [{ method }] }),
            'pre given as a function': (method) => ({ pre: [method] }),
            'pre in a parallel group': (method) => ({ pre: [[ok, { method, assign: 'k' }]] }),
            'the failAction of pre': (failAction) => ({
                pre: [{
                    method: () => {
                        throw new Error('x')
                    },
                    failAction
                }]
            }),
            'the failAction of pre in a parallel group': (failAction) => ({
                pre: [[ok, {
                    method: () => {
                        throw new Error('x')
                    },
                    assign: 'k',
                    failAction
                }]]
            }),
            'onPreHandler': (method) => ({ ext: { onPreHandler: { method } } }),
            'onPreHandler given as an array': (method) => ({ ext: { onPreHandler: [{ method: [(q, h) => h.continue, method] }] } }),
            'onPostAuth': (method) => ({ ext: { onPostAuth: { method } } }),
            'the failAction of validate': (failAction) => ({
                validate: {
                    query: () => {
                        throw new Error('x')
                    },
                    failAction
                }
            }),
        }
        for (let [form, to] of Object.entries(items)) {
            let toss = () => {
                throw new Error('x')
            }
            Object.assign(places, {
                [`pre given ${form}`]: (method) => ({ pre: [to({ method })] }),
                [`pre in a parallel group given ${form}`]: (method) => ({ pre: [[ok, to({ method, assign: 'k' })]] }),
                [`the failAction of pre given ${form}`]: (failAction) => ({ pre: [to({ method: toss, failAction })] }),
                [`onPostAuth given ${form}`]: (method) => ({ ext: { onPostAuth: to({ method }) } }),
                [`onPreHandler given ${form}`]: (method) => ({ ext: { onPreHandler: to({ method }) } }),
                [`onPreHandler with several functions given ${form}`]: (method) => ({ ext: { onPreHandler: [to({ method: [(q, h) => h.continue, method] })] } }),
            })
        }
        for (let [place, make] of Object.entries(places)) {
            it(`${place}: 500 handlerError and the handler is not run`, async function() {
                for (let [name, fun] of Object.entries(bads)) {
                    kit.logs.length = 0
                    let r = await kit.one(ok, { options: make(fun) })
                    assert.deepEqual([brief(r), r.n, r.result.kind], [F500, 0, 'handlerError'], name)
                    assert.equal(kit.logs.length, 1, name)
                    noSecret(r)
                }
            })
        }

        it('onCredentials, which hapi runs only with an auth strategy: 500 handlerError and the handler is not run', async function() {
            let before = (server) => {
                server.auth.scheme('any', () => ({ authenticate: (q, h) => h.authenticated({ credentials: {} }) }))
                server.auth.strategy('any', 'any')
            }
            for (let [name, method] of Object.entries(bads)) {
                let r = await kit.one(ok, { before, options: { auth: 'any', ext: { onCredentials: { method } } } })
                assert.deepEqual([brief(r), r.n, r.result.kind], [F500, 0, 'handlerError'], name)
                noSecret(r)
            }
        })

        describe('extensions that the server gives to all routes by routes.ext', function() {
            //與寫在路由之options.ext者相同: 失敗依失敗表回覆並記錄一筆, 正常者依hapi之定義執行
            let anyAuth = (server) => {
                server.auth.scheme('any', () => ({ authenticate: (q, h) => h.authenticated({ credentials: {} }) }))
                server.auth.strategy('any', 'any')
            }
            let odd = {
                ...bads,
                'throws a frozen error': () => {
                    throw Object.freeze(new Error(SECRET))
                },
                'returns an error': () => new Error(SECRET),
            }
            let modes = { 'a self-built server': undefined, 'an external server': { external: true } }

            //[擴充點, 處理函數執行次數]
            for (let [point, n] of [['onCredentials', 0], ['onPostAuth', 0], ['onPreHandler', 0], ['onPostHandler', 1]]) {
                for (let [mode, attach] of Object.entries(modes)) {
                    it(`${point} of ${mode}: 500 handlerError with one record`, async function() {
                        for (let [name, method] of Object.entries(odd)) {
                            let seen = []
                            let r = await kit.one(ok, {
                                attach,
                                before: anyAuth,
                                serverOpt: { routes: { ext: { [point]: { method } } } },
                                options: { auth: 'any' },
                                opt: { funLog: (label, safe) => seen.push([safe.kind, safe.reasonCode, safe.status, safe.route]) },
                            })
                            assert.deepEqual([brief(r), r.n, r.result], [F500, n, { gate: 'login', kind: 'handlerError', status: 500 }], name)
                            assert.deepEqual(seen.filter(([kind]) => kind !== undefined), [['handlerError', 'thrown', 500, 'GET /a']], name)
                            noSecret(r)
                        }
                    })
                }
            }

            it('those that do not fail run in order with their own bind, and options.ext of the route replaces the same point', async function() {
                let seen = []
                let mark = (name) => function(q, h) {
                    seen.push([name, this?.id])
                    return h.continue
                }
                let ext = {
                    onPostAuth: { method: mark('server onPostAuth') },
                    onPreHandler: [{ method: [mark('server 1'), mark('server 2')], options: { bind: { id: 5 } } }, { method: mark('server 3') }],
                }
                let r = await kit.one(ok, { serverOpt: { routes: { ext } } })
                assert.deepEqual([brief(r), seen], ['200 reached', [['server onPostAuth', undefined], ['server 1', 5], ['server 2', 5], ['server 3', undefined]]])
                seen.length = 0
                r = await kit.one(ok, { serverOpt: { routes: { ext } }, options: { ext: { onPreHandler: { method: mark('route'), options: { bind: { id: 7 } } } } } })
                assert.deepEqual([brief(r), seen], ['200 reached', [['server onPostAuth', undefined], ['route', 7]]])
                //undefined為未給, 伺服器層者照常執行(hapi之定義)
                seen.length = 0
                r = await kit.one(ok, { serverOpt: { routes: { ext: { ...ext, onPostHandler: undefined } } }, options: { ext: { onPostAuth: undefined } } })
                assert.deepEqual([brief(r), seen.map(([name]) => name)], ['200 reached', ['server onPostAuth', 'server 1', 'server 2', 'server 3']])
                r = await kit.one(ok, { serverOpt: { routes: { ext: { onPreHandler: { method: (q, h) => h.response('stop').code(409).takeover() } } } } })
                assert.deepEqual([brief(r), r.n, r.result.kind], ['409 stop', 0, ''])
                assert.deepEqual(kit.logs, [])
            })

            it('the routes that are not of the gate keep the functions given by the server', async function() {
                let method = (q, h) => h.continue
                let m = await kit.start({ attach: { external: true }, serverOpt: { routes: { ext: { onPreHandler: { method } } } }, before: (server) => server.route({ method: 'GET', path: '/own', handler: ok }), defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
                let funOf = (path) => m.server.table().find((v) => v.path === path).settings.ext.onPreHandler[0].method[0]
                assert.deepEqual([funOf('/own') === method, funOf('/a') === method, m.server.settings.routes.ext.onPreHandler[0].method[0] === method], [true, false, true])
                kit.logs.length = 0 //attach時之提示
            })

        })

        it('pre and ext given in any form work as hapi defines', async function() {
            //assign、options與failAction於各種形式皆生效, 與純物件相同
            for (let to of [(o) => o, ...Object.values(items)]) {
                let seen = []
                let toss = () => {
                    throw new Error('x')
                }
                let mark = (name) => to({
                    method: [function(q, h) {
                        seen.push([name, this.n])
                        return h.continue
                    }],
                    options: { bind: { n: name.length } },
                })
                let options = {
                    pre: [to({ method: () => 1, assign: 'a' }), [to({ method: () => 2, assign: 'b' }), to({ method: toss, assign: 'c', failAction: () => 3 })], to({ method: toss, failAction: 'ignore' })],
                    ext: { onPostAuth: mark('onPostAuth'), onPreHandler: [mark('first'), mark('second')], onPostHandler: mark('onPostHandler') },
                }
                let r = await kit.one((q) => q.pre, { options })
                assert.deepEqual([brief(r), seen], ['200 {"a":1,"b":2,"c":3}', [['onPostAuth', 10], ['first', 5], ['second', 6], ['onPostHandler', 13]]])
            }
        })

        it('h.continue returned by the failAction of pre: 500 handlerError, with one record', async function() {
            //該處沒有可接續之值, 不同於其餘可回傳h.continue之位置
            let method = () => {
                throw new Error(SECRET)
            }
            let item = { method, assign: 'k', failAction: (q, h) => h.continue }
            for (let pre of [[item], [[ok, item]], [items['as an object of a class'](item)]]) {
                let seen = []
                let r = await kit.one(ok, { options: { pre }, opt: { funLog: (label, safe, detail) => seen.push([safe.kind, safe.reason, safe.status, detail.message]) } })
                assert.deepEqual([brief(r), r.n, r.result], [F500, 0, { gate: 'login', kind: 'handlerError', status: 500 }])
                assert.deepEqual(seen, [['handlerError', 'thrown', 500, 'the failAction of pre must not return h.continue']])
                noSecret(r)
            }
        })

        it('h.continue returned at the other places goes on, and by the handler is 204', async function() {
            let go = (q, h) => h.continue
            let toss = () => {
                throw new Error('x')
            }
            let others = {
                'pre': { pre: [go] },
                'onPostAuth': { ext: { onPostAuth: { method: go } } },
                'onPreHandler': { ext: { onPreHandler: { method: go } } },
                'onPostHandler': { ext: { onPostHandler: { method: go } } },
                'validate.failAction': { validate: { query: toss, failAction: go } },
                'response.failAction': { response: { schema: toss, failAction: go } },
            }
            for (let [place, options] of Object.entries(others)) {
                let r = await kit.one(ok, { options })
                assert.deepEqual([brief(r), r.n, r.result.kind], ['200 reached', 1, ''], place)
            }
            assert.equal(brief(await kit.one(go)), '204')
            assert.deepEqual(kit.logs, [])
        })

        it('the failAction of pre that does not fail works as hapi defines', async function() {
            let method = () => {
                throw new Error(SECRET)
            }
            for (let [failAction, value] of [[() => 'instead', 'instead'], [(q, h) => h.response('stop').code(409).takeover(), null], ['ignore', null], ['log', null]]) {
                let seen = []
                let r = await kit.one((q) => {
                    seen.push(q.pre.k instanceof Error ? null : q.pre.k)
                    return 'reached'
                }, { options: { pre: [{ method, assign: 'k', failAction }] } })
                let isStopped = typeof failAction === 'function' && value === null
                assert.deepEqual([brief(r), seen], isStopped ? ['409 stop', []] : ['200 reached', [value]])
            }
            assert.equal(brief(await kit.one(ok, { options: { pre: [{ method, failAction: 'error' }] } })), F500)
        })

        for (let [form, to] of Object.entries({ 'as a plain object': (o) => o, ...items })) {
            it(`onPostHandler given ${form}: 500 handlerError after the handler`, async function() {
                for (let [name, method] of Object.entries(bads)) {
                    let r = await kit.one(ok, { options: { ext: { onPostHandler: to({ method }) } } })
                    assert.deepEqual([brief(r), r.n, r.result.kind], [F500, 1, 'handlerError'], name)
                    noSecret(r)
                }
            })
        }

        it('response.failAction: 500 handlerError', async function() {
            for (let [name, failAction] of Object.entries(bads)) {
                kit.logs.length = 0
                let schema = () => {
                    throw new Error('x')
                }
                let r = await kit.one(ok, { options: { response: { schema, failAction } } })
                assert.deepEqual([brief(r), r.n, r.result.kind], [F500, 1, 'handlerError'], name)
                assert.equal(kit.logs.length, 1, name)
                noSecret(r)
            }
        })

    })

    describe('errors that hapi alone can not handle', function() {
        //hapi會改寫例外物件, 遇此類例外時自己拋錯, 成為未處理之rejection且請求懸置; useKit於每案後斷言無未處理之rejection
        let Fixed = class extends Error {
            get data() {
                return 1
            }
        }
        let odds = {
            'a frozen error': () => Object.freeze(new RangeError(SECRET)),
            'a sealed error': () => Object.seal(new RangeError(SECRET)),
            'an error with a read-only property': () => new Fixed(SECRET),
            ...Object.fromEntries(['isBoom', 'isServer', 'message', 'output'].map((k) => [`an error whose ${k} is read-only and empty`, () => {
                return Object.defineProperty(new RangeError(SECRET), k, { get: () => '' })
            }])),
            'a Boom without output': () => Object.assign(new Error(SECRET), { isBoom: true }),
            'a Boom without headers': () => Object.assign(new Error(SECRET), { isBoom: true, output: { statusCode: 404, payload: {} } }),
            'a Boom without payload': () => Object.assign(new Error(SECRET), { isBoom: true, output: { statusCode: 404, headers: {} } }),
            'an error whose details is a text': () => Object.assign(new Error(SECRET), { details: SECRET }),
            'an error whose details have no path': () => Object.assign(new Error(SECRET), { details: [{ message: SECRET }] }),
            'an AssertionError': () => new assert.AssertionError({ message: SECRET }),
            'a TypeError': () => new TypeError(SECRET),
            'a string': () => SECRET,
            'null': () => null,
            'undefined': () => undefined,
            'a revoked proxy': () => {
                let { proxy, revoke } = Proxy.revocable(new Error(SECRET), {})
                revoke()
                return proxy
            },
        }
        let toss = (make) => () => {
            throw make()
        }
        //[位置, 路由設定(拋錯之函數), 處理函數執行次數, 回覆, 種類]
        let places = [
            ['the handler', null, 1, F500, 'handlerError'],
            ['pre', (fun) => ({ pre: [fun] }), 0, F500, 'handlerError'],
            ['the failAction of pre', (failAction) => ({
                pre: [{
                    method: () => {
                        throw new Error('x')
                    },
                    failAction
                }]
            }), 0, F500, 'handlerError'],
            ['ext.onPreHandler', (method) => ({ ext: { onPreHandler: { method } } }), 0, F500, 'handlerError'],
            ['ext.onPostHandler', (method) => ({ ext: { onPostHandler: { method } } }), 1, F500, 'handlerError'],
            ...['headers', 'params', 'query', 'payload', 'state'].map((k) => [`validate.${k}`, (fun) => ({ validate: { [k]: fun } }), 0, F400, 'badRequest']),
            ['validate.failAction', (failAction) => ({
                validate: {
                    query: () => {
                        throw new Error('x')
                    },
                    failAction
                }
            }), 0, F500, 'handlerError'],
            ['response.schema', (schema) => ({ response: { schema } }), 1, F500, 'handlerError'],
            ['response.status', (fun) => ({ response: { status: { 200: fun } } }), 1, F500, 'handlerError'],
            ['response.failAction', (failAction) => ({
                response: {
                    schema: () => {
                        throw new Error('x')
                    },
                    failAction
                }
            }), 1, F500, 'handlerError'],
        ]
        for (let [place, make, n, reply, kind] of places) {
            it(`thrown by ${place}: ${kind}`, async function() {
                for (let [name, odd] of Object.entries(odds)) {
                    kit.logs.length = 0
                    let r = await kit.one(make === null ? toss(odd) : ok, {
                        method: 'POST',
                        path: '/{p}', //有路徑參數才能驗證params
                        options: make === null ? {} : make(toss(odd)),
                        req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' },
                    })
                    assert.deepEqual([brief(r), r.n, r.result.kind], [reply, n, kind], name)
                    assert.equal(kit.logs.length, kind === 'handlerError' ? 1 : 0, name)
                    noSecret(r)
                }
            })
        }

        it('returned by the handler, pre and ext', async function() {
            for (let name of ['a frozen error', 'an error with a read-only property', 'a Boom without output']) {
                for (let [place, make, n] of places.slice(0, 5)) {
                    let r = await kit.one(make === null ? odds[name] : ok, { method: 'POST', options: make === null ? {} : make(odds[name]), req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' } })
                    assert.deepEqual([brief(r), r.n], [F500, n], `${name} ${place}`)
                }
            }
        })

        it('the log has the original error', async function() {
            let unreadable = () => Object.defineProperty(new RangeError(SECRET), 'data', {
                get: () => {
                    throw new Error('x')
                },
                set: () => {},
            })
            for (let make of [odds['a frozen error'], unreadable]) {
                let seen = []
                let r = await kit.one(toss(make), { opt: { funLog: (label, safe, detail) => seen.push([safe.errType, detail && detail.message]) } })
                assert.deepEqual([brief(r), seen], [F500, [['RangeError', SECRET]]])
            }
        })

        it('a Boom without headers thrown by an ext of the server itself: 500, the log has it', async function() {
            //伺服器層之擴充點不經外包, 假造之Boom直接到出口
            let seen = []
            let r = await kit.one(ok, {
                opt: { funLog: (label, safe, detail) => seen.push([safe.reason, safe.errType, detail.message]) },
                before: (server) => server.ext('onPreHandler', toss(odds['a Boom without headers'])),
            })
            assert.deepEqual([brief(r), r.n, seen], [F500, 0, [['thrown', 'Error', SECRET]]])
        })

        it('a failAction gets the text of what is thrown, and the same object when hapi can handle it', async function() {
            let seen = []
            let own = Object.assign(new Error('m2'), { code: 'E1', details: [{ path: ['a', 'b'] }] })
            for (let err of [Object.freeze(new Error('m1')), own, 'm3', { message: 'm4' }, { message: 5 }, new Error('m6'), Boom.badRequest('m7')]) {
                await kit.one(ok, {
                    options: {
                        validate: {
                            query: toss(() => err),
                            failAction: (q, h, e) => {
                                seen.push([e.message, e === err])
                                throw e
                            }
                        }
                    }
                })
            }
            assert.deepEqual(seen, [['m1', false], ['m2', true], ['m3', false], ['m4', false], ['Bad Request', false], ['m6', true], ['m7', true]]) //沒有文字者由hapi填入
        })

        it('a Boom thrown by validate keeps its status, unless hapi can not read its details', async function() {
            for (let [details, reply] of [[undefined, F403], [[{ path: ['a'] }], F403], [SECRET, F400], [[{}], F400]]) {
                let query = toss(() => Object.assign(Boom.forbidden(SECRET), { details }))
                assert.equal(brief(await kit.one(ok, { options: { validate: { query } } })), reply)
            }
        })

        it('a Boom thrown by the handler keeps its status, whatever its details are', async function() {
            //details只於驗證輸入時由hapi讀取
            for (let details of [undefined, [{ path: ['a'] }], SECRET, [{}]]) {
                let r = await kit.one(toss(() => Object.assign(Boom.forbidden(SECRET), { details })))
                assert.deepEqual([brief(r), r.n], [F403, 1])
            }
        })

        it('a rejection of validate is the same as an error it throws', async function() {
            for (let [name, odd] of Object.entries(odds)) {
                let query = async () => {
                    throw odd()
                }
                let r = await kit.one(ok, { options: { validate: { query } } })
                assert.deepEqual([brief(r), r.n], [F400, 0], name)
                noSecret(r)
            }
        })

        it('a rule of validate that is not a function is kept', async function() {
            for (let [query, reply] of [[false, F400], [true, '200 reached']]) {
                let r = await kit.one(ok, { options: { validate: { query } } })
                assert.equal(brief(r), '200 reached')
                assert.equal(brief(await r.m.call('GET', '/a?b=1', { headers: AUTH })), reply)
            }
        })

        it('the log says that a symbol was returned', async function() {
            let seen = []
            await kit.one(() => Symbol(SECRET), { opt: { funLog: (label, safe, detail) => seen.push([safe.reason, detail.message]) } })
            assert.deepEqual(seen, [['thrown', 'a route function must not return a symbol other than h.continue']])
        })

        it('without response.failAction, the log gets the error of response.schema', async function() {
            let seen = []
            let opt = { funLog: (label, { reason, errType }, detail) => seen.push([reason, errType, detail.message]) }
            let options = { response: { schema: toss(() => Object.freeze(new RangeError(SECRET))) } }
            assert.equal(brief(await kit.one(ok, { opt, options })), F500)
            assert.deepEqual(seen, [['thrown', 'RangeError', SECRET]])
        })

        //key, 讀取即拋錯之鍵; hapi於取得函數之回傳值後讀取pipe
        let unreadable = (key) => new Proxy({ a: 1 }, {
            get: (o, k) => {
                if (k === key) {
                    throw new TypeError(SECRET)
                }
                return o[k]
            },
        })
        //gives, 可以回傳物件之位置: [位置, 路由設定, 處理函數執行次數]
        let gives = [
            ...places.filter(([place]) => !['response.schema', 'response.status'].includes(place) && (!place.startsWith('validate.') || place === 'validate.failAction')),
            ['a group of pre', (fun) => ({ pre: [[fun, () => 'y']] }), 0],
            ['ext.onPostAuth', (method) => ({ ext: { onPostAuth: { method } } }), 0],
        ]
        for (let [place, make, n] of gives) {
            it(`an object whose pipe can not be read, given by ${place}: handlerError with one record`, async function() {
                for (let give of [() => unreadable('pipe'), async () => unreadable('pipe'), () => Object.defineProperty({}, 'pipe', { get: toss(() => new TypeError(SECRET)) })]) {
                    kit.logs.length = 0
                    let r = await kit.one(make === null ? give : ok, { options: make === null ? {} : make(give) })
                    assert.deepEqual([brief(r), r.n, r.result], [F500, n, { gate: 'login', kind: 'handlerError', status: 500 }])
                    assert.deepEqual(kit.safes(), [{ kind: 'handlerError', reason: 'thrown', reasonCode: 'thrown', status: 500, route: 'GET /a', errType: 'TypeError' }])
                    noSecret(r)
                }
            })
        }

        it('an object with another key that can not be read is still given to hapi', async function() {
            let give = () => unreadable('source')
            assert.equal(brief(await kit.one(give)), '200 {"a":1}')
            for (let [place, make] of gives.filter(([v]) => ['pre', 'a group of pre', 'the failAction of pre'].includes(v))) {
                assert.equal(brief(await kit.one(ok, { options: make(give) })), '200 reached', place)
            }
            assert.deepEqual(kit.logs, [])
        })

        it('the settings of response other than failAction are kept', async function() {
            let schema = (v) => ({ a: v.a + 1 })
            let r = await kit.one(() => ({ a: 1 }), { options: { response: { schema, modify: true } } })
            assert.equal(brief(r), '200 {"a":2}')
            for (let options of [{ response: { schema: toss(() => new TypeError('x')), failAction: 'log' } }, { response: { schema: toss(() => new TypeError('x')) } }]) {
                let isLog = options.response.failAction === 'log'
                assert.equal(brief(await kit.one(ok, { options })), isLog ? '200 reached' : F500)
                assert.equal(brief(await kit.one(ok, { options, serverOpt: { routes: { response: { failAction: 'log' } } } })), '200 reached')
            }
        })

    })

    describe('Boom errors thrown on purpose', function() {
        let rows = [
            [400, F400],
            [401, F401],
            [403, F403],
            [404, F404],
            [408, fail(408, 'request timeout', 'bodyTimeout')],
            [411, fail(411, 'content-length is required', 'lengthRequired')],
            [413, fail(413, 'payload too large', 'bodyTooLarge')],
            [415, fail(415, 'unsupported media type', 'badMediaType')],
            [409, fail(409, 'conflict', 'clientError')],
            [410, fail(410, 'gone', 'clientError')],
            [429, fail(429, 'too many requests', 'clientError')],
            [499, fail(499, 'bad request', 'clientError')],
        ]
        for (let [status, reply] of rows) {
            it(`${status}: fixed text, the console is quiet`, async function() {
                let seen = []
                let handler = () => {
                    throw new Boom.Boom(SECRET, { statusCode: status, data: { a: SECRET } })
                }
                let r = await kit.one(handler)
                assert.deepEqual([brief(r), r.n, r.result], [reply, 1, { gate: 'login', kind: JSON.parse(r.body).code, status }])
                assert.deepEqual(kit.logs, [])
                noSecret(r)
                await kit.one(handler, { opt: { funLog: (label, safe) => seen.push(safe) } })
                assert.deepEqual(seen.map((v) => [v.kind, v.reason, v.status]), [[r.result.kind, 'thrown', status]])
            })
        }

        it('every 4xx of Node uses its standard text in lower case', async function() {
            let m = await kit.start({
                defs: {
                    method: 'GET',
                    path: '/a/{status}',
                    gate: 'public',
                    handler: (q) => {
                        throw new Boom.Boom('x', { statusCode: Number(q.params.status) })
                    }
                }
            })
            //rows所列為有專屬種類者(400至415)與數個一般者, 其餘一律為clientError; 每個狀態碼皆斷言狀態碼、種類與文字
            let own = new Map(rows)
            let codes = Object.keys(http.STATUS_CODES).map(Number).filter((v) => v >= 400 && v <= 499)
            for (let code of codes) {
                let reply = own.get(code) ?? fail(code, http.STATUS_CODES[code].toLowerCase(), 'clientError')
                assert.equal(brief(await m.call('GET', `/a/${code}`)), reply, String(code))
            }
            assert.ok(codes.filter((v) => !own.has(v)).length > 15)
        })

        it('any other status, or one that is not an integer, is 500', async function() {
            for (let statusCode of [200, 399, 400.5, 500, 502, 504, 599, 600, 1000, -1, 0, NaN, '404', null, undefined]) {
                let r = await kit.one(() => {
                    throw Object.assign(new Error(SECRET), { isBoom: true, output: { statusCode, payload: { message: SECRET }, headers: {} } })
                })
                assert.deepEqual([brief(r), r.result.kind], [F500, 'handlerError'], String(statusCode))
                noSecret(r)
            }
        })

        it('503: unavailable, always logged', async function() {
            let r = await kit.one(() => {
                throw Boom.serverUnavailable(SECRET)
            })
            assert.deepEqual([brief(r), r.result.kind], [F503, 'unavailable'])
            assert.deepEqual(kit.safes().map((v) => v.reason), ['thrown'])
            noSecret(r)
        })

        it('only retry-after and allow are kept from its headers', async function() {
            let handler = () => {
                let e = Boom.tooManyRequests(SECRET)
                Object.assign(e.output.headers, { 'retry-after': 30, 'allow': 'GET', 'x-reason': SECRET, 'location': SECRET, 'set-cookie': SECRET })
                throw e
            }
            let r = await kit.one(handler)
            assert.deepEqual([r.headers['retry-after'], r.headers.allow, r.headers['x-reason'], r.headers.location, r.headers['set-cookie']], ['30', 'GET', undefined, undefined, undefined])
            noSecret(r)
        })

        it('connection is kept only when its value is exactly close, and never on HTTP/2', async function() {
            let headers = { ...AUTH, connection: 'keep-alive' }
            for (let [name, value, seen] of [['connection', 'close', 'close'], ['Connection', 'close', 'close'], ['connection', 'Close', 'keep-alive'], ['connection', 'close, x-a', 'keep-alive'], ['connection', 'keep-alive', 'keep-alive'], ['x-b', 'close', 'keep-alive']]) {
                let handler = () => {
                    let e = Boom.badRequest(SECRET)
                    e.output.headers[name] = value
                    throw e
                }
                let r = await kit.one(handler, { req: { headers } })
                assert.deepEqual([brief(r), r.headers.connection], [F400, seen], `${name}: ${value}`)

                let sent = []
                let before = (server) => server.events.on('response', (req) => sent.push(req.response.headers.connection))
                let m = await kit.start({ before, serverOpt: genH2(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                assert.equal(brief(await call2(m.port, 'GET', '/a', { headers: AUTH })), F400)
                await until(() => sent.length > 0, 'the response event')
                assert.deepEqual(sent, [undefined], `${name}: ${value}`)
            }
        })

        it('connection: close is also kept when the failAction of pre throws it', async function() {
            for (let [value, seen] of [['close', 'close'], ['Close', 'keep-alive']]) {
                let method = () => {
                    throw new Error('x')
                }
                let failAction = () => {
                    let e = Boom.badRequest(SECRET)
                    e.output.headers.connection = value
                    throw e
                }
                let r = await kit.one(ok, { options: { pre: [{ method, failAction }] }, req: { headers: { ...AUTH, connection: 'keep-alive' } } })
                assert.deepEqual([brief(r), r.headers.connection, r.n], [F400, seen, 0], value)
            }
        })

        it('the names of its headers are not case sensitive', async function() {
            //Boom.methodNotAllowed之第三個引數於output.headers所用之鍵為Allow
            let rows = [
                [() => Boom.methodNotAllowed(SECRET, { a: SECRET }, ['GET', 'PUT']), 405, 'GET, PUT', undefined],
                [() => {
                    let e = Boom.tooManyRequests(SECRET)
                    e.output.headers['Retry-After'] = 30
                    e.output.headers['X-Reason'] = SECRET
                    return e
                }, 429, undefined, '30'],
            ]
            for (let [make, status, allow, retry] of rows) {
                let r = await kit.one(() => {
                    throw make()
                })
                assert.deepEqual([r.status, r.headers.allow, r.headers['retry-after'], r.headers['x-reason']], [status, allow, retry, undefined])
                noSecret(r)
            }
        })

        it('a kept header with a value that is not plain text is dropped', async function() {
            for (let value of ['a\r\nx-b: 1', '', 'é', 'x'.repeat(129)]) {
                let r = await kit.one(() => {
                    let e = Boom.tooManyRequests()
                    e.output.headers['retry-after'] = value
                    throw e
                })
                assert.deepEqual([r.status, r.headers['retry-after'], r.headers['x-b']], [429, undefined, undefined])
            }
        })

        it('401 has the fixed www-authenticate', async function() {
            let r = await kit.one(() => {
                throw Boom.unauthorized(SECRET, 'Custom')
            })
            assert.deepEqual([brief(r), r.headers['www-authenticate']], [F401, 'Bearer'])
            noSecret(r)
        })

    })

    describe('options.timeout.server', function() {
        let never = () => new Promise(() => {})

        it('503 unavailable with its own reason', async function() {
            let r = await kit.one(never, { options: { timeout: { server: 60 } } })
            assert.deepEqual([brief(r), r.result], [F503, { gate: 'login', kind: 'unavailable', status: 503 }])
            assert.deepEqual(kit.safes().map((v) => v.reason), ['timeout.server reached'])
        })

        it('a Boom of 503 thrown before the limit, or without a limit, is not taken as the limit', async function() {
            for (let options of [{ timeout: { server: 60000 } }, {}]) {
                kit.logs.length = 0
                await kit.one(() => {
                    throw Boom.serverUnavailable('x')
                }, { options })
                assert.deepEqual(kit.safes().map((v) => v.reason), ['thrown'])
            }
        })

        it('a limit of 1 millisecond is also told apart', async function() {
            await kit.one(never, { options: { timeout: { server: 1 } } })
            assert.deepEqual(kit.safes().map((v) => v.reason), ['timeout.server reached'])
        })

        it('is told apart by the time since the request, less than 5 milliseconds before the limit', async function() {
            let now = Date.now
            for (let [ms, reason] of [[995, 'thrown'], [996, 'timeout.server reached']]) {
                kit.logs.length = 0
                try {
                    await kit.one((req) => {
                        Date.now = () => req.info.received + ms
                        throw Boom.serverUnavailable('x')
                    }, { options: { timeout: { server: 1000 } } })
                }
                finally {
                    Date.now = now
                }
                assert.deepEqual(kit.safes().map((v) => v.reason), [reason])
            }
        })

        it('what a late handler returns has no effect', async function() {
            let isDone = false
            let r = await kit.one(async () => {
                await sleep(120)
                isDone = true
                return 'late'
            }, { options: { timeout: { server: 40 } } })
            assert.equal(brief(r), F503)
            await until(() => isDone)
            await sleep(20)
            assert.equal(kit.logs.length, 1)
        })

        it('what a late function throws is logged on its own, and the reply is not changed', async function() {
            let late = async () => {
                await sleep(120)
                throw new RangeError(SECRET)
            }
            let bad = () => {
                throw new Error('x')
            }
            let n = 0 //處理函數之執行次數: 其前之函數於逾時後才失敗者, 處理函數不得執行
            let count = () => ++n
            let rows = {
                'the handler': [late, {}],
                'pre': [count, { pre: [late] }],
                'failAction of pre': [count, { pre: [{ method: bad, failAction: late }] }],
                'ext': [count, { ext: { onPreHandler: { method: late } } }],
                'failAction of validate': [count, { validate: { query: bad, failAction: late } }],
            }
            for (let [name, [handler, options]] of Object.entries(rows)) {
                kit.logs.length = 0
                let r = await kit.one(handler, { options: { ...options, timeout: { server: 40 } } })
                assert.deepEqual([brief(r), r.result], [F503, { gate: 'login', kind: 'unavailable', status: 503 }], name)
                await until(() => kit.logs.length > 1, name)
                await sleep(20)
                assert.deepEqual(kit.safes(), [
                    { kind: 'unavailable', reason: 'timeout.server reached', reasonCode: 'serverTimeout', status: 503, route: 'GET /a', errType: 'Error' },
                    { kind: 'handlerError', reason: 'thrown after the request is over', reasonCode: 'thrownLate', status: 500, route: 'GET /a', errType: 'RangeError' },
                ], name)
                assert.deepEqual([r.m.results.length, n], [1, 0], name)
                noSecret(r)
            }
        })

        it('a late failure of 4xx or of genFail keeps its own kind in the log', async function() {
            let seen = []
            let funLog = (label, safe) => seen.push([safe.kind, safe.reason, safe.status])
            let r = await kit.one(async (q, h, gate) => {
                await sleep(120)
                throw gate.genFail('busy', 409, 'busy')
            }, { opt: { funLog }, options: { timeout: { server: 40 } } })
            assert.equal(brief(r), F503)
            await until(() => seen.length > 1)
            assert.deepEqual(seen[1], ['busy', 'thrown after the request is over', 409])
        })

        it('without it a handler that never finishes leaves the request pending', async function() {
            //規格5.1末之界限: 本套件不代為設定
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: never } })
            assert.equal((await m.call('GET', '/a', { headers: AUTH, ms: 200 })).status, 'HANG')
        })

    })

    describe('genFail', function() {

        it('its kind, status, msg and data are sent; its cause is only logged', async function() {
            let seen = []
            let handler = (q, h, gate) => {
                throw gate.genFail('CHROME_NOT_OPEN', 503, 'chrome is not open', { data: { retry: 'after_recovery' }, cause: new TypeError(SECRET) })
            }
            let r = await kit.one(handler)
            assert.deepEqual([brief(r), r.result], ['503 {"err":"chrome is not open","code":"CHROME_NOT_OPEN","data":{"retry":"after_recovery"}}', { gate: 'login', kind: 'CHROME_NOT_OPEN', status: 503 }])
            assert.deepEqual(kit.safes(), [{ kind: 'CHROME_NOT_OPEN', reason: 'genFail', reasonCode: 'genFail', status: 503, route: 'GET /a', errType: 'TypeError' }])
            noSecret(r)
            await kit.one(handler, { opt: { funLog: (label, safe, detail) => seen.push(detail) } })
            assert.equal(seen[0].message, SECRET)
        })

        it('4xx is quiet on the console, 5xx is logged; without cause there is no error type', async function() {
            let make = (status) => (q, h, gate) => {
                throw gate.genFail('x', status, 'm')
            }
            for (let [status, n] of [[400, 0], [499, 0], [500, 1], [599, 1]]) {
                kit.logs.length = 0
                let r = await kit.one(make(status))
                assert.deepEqual([brief(r), kit.logs.length], [fail(status, 'm', 'x'), n])
            }
            assert.deepEqual(kit.safes(), [{ kind: 'x', reason: 'genFail', reasonCode: 'genFail', status: 599, route: 'GET /a' }])
        })

        it('works when thrown by pre, ext and failAction, and when returned', async function() {
            let reply = fail(409, 'busy', 'busy')
            let gate
            let toss = () => {
                throw gate.genFail('busy', 409, 'busy')
            }
            let run = async (handler, options) => {
                let r = await kit.one(handler, {
                    options,
                    before: (s, g) => {
                        gate = g
                    },
                })
                return [brief(r), r.n]
            }
            assert.deepEqual(await run(ok, { pre: [toss] }), [reply, 0])
            assert.deepEqual(await run(ok, { pre: [[ok, toss]] }), [reply, 0]) //並行之一組
            assert.deepEqual(await run(ok, { pre: [[{ method: toss, assign: 'k' }]] }), [reply, 0])
            assert.deepEqual(await run(ok, {
                pre: [{
                    method: () => {
                        throw new Error('x')
                    },
                    failAction: toss
                }]
            }), [reply, 0])
            assert.deepEqual(await run(ok, { ext: { onPreHandler: { method: toss } } }), [reply, 0])
            assert.deepEqual(await run(ok, {
                validate: {
                    query: () => {
                        throw new Error('x')
                    },
                    failAction: toss
                }
            }), [reply, 0])
            assert.deepEqual(await run(ok, {
                response: {
                    schema: () => {
                        throw new Error('x')
                    },
                    failAction: toss
                }
            }), [reply, 1])
            assert.deepEqual(await run(() => gate.genFail('busy', 409, 'busy')), [reply, 1])
            assert.deepEqual(await run(async () => toss()), [reply, 1])
        })

        it('a failAction can show the message of a check that is safe to show', async function() {
            let gate
            let failAction = (q, h, err) => {
                throw gate.genFail('VALIDATION', 400, err.message)
            }
            let r = await kit.one(ok, {
                method: 'POST',
                serverOpt: { routes: { validate: { failAction } } },
                before: (s, g) => {
                    gate = g
                },
                options: {
                    validate: {
                        payload: () => {
                            throw new Error('mouse x is required')
                        }
                    }
                },
                req: { headers: { ...AUTH, ...JSON_TYPE }, body: '{}' },
            })
            assert.deepEqual([brief(r), r.n], [fail(400, 'mouse x is required', 'VALIDATION'), 0])
        })

        it('the result of another gate is an unexpected error', async function() {
            let other = await kit.start({ noStart: true })
            let r = await kit.one(() => {
                throw other.gate.genFail('x', 400, SECRET)
            })
            assert.equal(brief(r), F500)
            noSecret(r)
        })

        it('data that can not be serialized is dropped and logged', async function() {
            for (let data of [circ(), { a: 1n }]) {
                kit.logs.length = 0
                let r = await kit.one((q, h, gate) => {
                    throw gate.genFail('conflict', 409, 'x', { data })
                })
                assert.equal(brief(r), fail(409, 'x', 'conflict'))
                assert.deepEqual(kit.safes().map((v) => [v.reason, v.reasonCode]), [['data is not serializable', 'dataNotSerializable']])
            }
        })

        it('what is wrong with data goes to funLog, with the kind and status of the failure', async function() {
            let seen = []
            let funLog = (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message])
            let toJSON = () => {
                throw new Error(SECRET)
            }
            await kit.one((q, h, gate) => {
                throw gate.genFail('conflict', 409, 'x', { data: { a: { toJSON } } })
            }, { opt: { funLog } })
            assert.deepEqual(seen, [['conflict', 'genFail', 409, undefined], ['conflict', 'data is not serializable', 409, SECRET]])
        })

        it('data that is not a plain object or is empty is not sent', async function() {
            for (let data of [undefined, null, {}, [], 'x', 5, new Date()]) {
                let r = await kit.one((q, h, gate) => {
                    throw gate.genFail('conflict', 409, 'x', { data })
                })
                assert.equal(brief(r), fail(409, 'x', 'conflict'))
            }
        })

        it('401 by genFail also has www-authenticate', async function() {
            let r = await kit.one((q, h, gate) => {
                throw gate.genFail('expired', 401, 'the session is expired')
            })
            assert.deepEqual([brief(r), r.headers['www-authenticate']], [fail(401, 'the session is expired', 'expired'), 'Bearer'])
        })

        it('one that is frozen or sealed is still known, thrown or returned', async function() {
            let toss = (err) => {
                throw err
            }
            let addData = (err) => Object.assign(err, { data: new Error('other') }) //使用端自行附上之data不影響辨認
            for (let lock of [Object.freeze, Object.seal, Object.preventExtensions, addData]) {
                for (let send of [toss, (err) => err]) {
                    kit.logs.length = 0
                    let r = await kit.one((q, h, gate) => send(lock(gate.genFail('busy', 503, 'try later', { data: { sec: 5 }, cause: new TypeError(SECRET) }))))
                    assert.deepEqual([brief(r), r.result], ['503 {"err":"try later","code":"busy","data":{"sec":5}}', { gate: 'login', kind: 'busy', status: 503 }], lock.name)
                    assert.deepEqual(kit.safes(), [{ kind: 'busy', reason: 'genFail', reasonCode: 'genFail', status: 503, route: 'GET /a', errType: 'TypeError' }])
                    noSecret(r)
                }
            }
        })

        it('the same failure can be thrown more than once', async function() {
            let err
            let m = await kit.start({
                defs: (gate) => {
                    err = gate.genFail('busy', 409, 'busy')
                    return {
                        method: 'GET',
                        path: '/a',
                        gate: 'public',
                        handler: () => {
                            throw err
                        }
                    }
                }
            })
            for (let i = 0; i < 3; i++) {
                assert.equal(brief(await m.call('GET', '/a')), fail(409, 'busy', 'busy'))
            }
        })

    })

    describe('toReply', function() {

        it('gets kind, status, msg, can and data only, and decides the body', async function() {
            let seen = []
            let opt = {
                can: () => false,
                toReply: (v) => {
                    seen.push(v)
                    return { success: false, error: v.msg, ...v.data }
                },
            }
            assert.equal(brief(await kit.one(ok, { opt, req: { headers: {} } })), '401 {"success":false,"error":"unauthorized"}')
            assert.equal(brief(await kit.one(ok, { opt, gate: { can: 'item.edit' } })), '403 {"success":false,"error":"forbidden"}')
            assert.equal(brief(await kit.one(() => {
                throw new Error(SECRET)
            }, { opt })), '500 {"success":false,"error":"internal server error"}')
            let r = await kit.one((q, h, gate) => {
                throw gate.genFail('busy', 409, 'try later', { data: { sec: 5 }, cause: new Error(SECRET) })
            }, { opt })
            assert.equal(brief(r), '409 {"success":false,"error":"try later","sec":5}')
            assert.deepEqual(seen, [
                { kind: 'unauthorized', status: 401, msg: 'unauthorized', can: '', data: {} },
                { kind: 'forbidden', status: 403, msg: 'forbidden', can: 'item.edit', data: {} },
                { kind: 'handlerError', status: 500, msg: 'internal server error', can: '', data: {} },
                { kind: 'busy', status: 409, msg: 'try later', can: '', data: { sec: 5 } },
            ])
        })

        it('is used for unknown paths and preflight of a self-built server', async function() {
            let m = await kit.start({ opt: { toReply: ({ kind }) => ({ no: kind }) } })
            assert.equal(brief(await m.call('GET', '/nope')), '404 {"no":"notFound"}')
            assert.equal(brief(await m.call('OPTIONS', '/nope', { headers: { origin: 'https://a.b' } })), '403 {"no":"badOrigin"}')
        })

        let bads = {
            'throws': () => {
                throw new Error(SECRET)
            },
            'throws undefined': () => {
                throw undefined
            },
            'returns a promise': async () => ({ a: 1 }),
            'returns a promise that rejects': async () => {
                throw new Error(SECRET)
            },
            'returns a promise with its own tag that rejects': () => Object.defineProperty(Promise.reject(new Error(SECRET)), Symbol.toStringTag, { value: 'X' }),
            'returns a class instance with a then that rejects': () => new (class {
                then(resolve, reject) {
                    reject(new Error(SECRET))
                }
            })(),
            'returns undefined': () => undefined,
            'returns null': () => null,
            'returns a string': () => 'x',
            'returns an array': () => [1],
            'returns a circular object': circ,
            'returns an object with BigInt': () => ({ a: 1n }),
            'returns an object whose toJSON gives undefined': () => ({ toJSON: () => undefined }),
        }
        for (let [name, toReply] of Object.entries(bads)) {
            it(`${name}: the built-in shape is used and it is logged`, async function() {
                let r = await kit.one(ok, { opt: { toReply }, req: { headers: {} } })
                assert.equal(brief(r), F401)
                assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason, v.reasonCode, v.status]), [['unauthorized', 'toReply failed', 'toReplyFailed', 401]])
                noSecret(r)
            })
        }

        it('what is wrong with the result goes to funLog', async function() {
            let rows = [
                [() => 'x', 'must be a plain object'],
                [() => ({ toJSON: () => undefined }), 'must be serializable to JSON'],
                [bads.throws, SECRET],
            ]
            for (let [toReply, message] of rows) {
                let seen = []
                let funLog = (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail && detail.message])
                await kit.one(ok, { opt: { toReply, funLog }, req: { headers: {} } })
                assert.deepEqual(seen, [['unauthorized', 'no token', 401, undefined], ['unauthorized', 'toReply failed', 401, message]])
            }
        })

        it('can not change the status code and headers', async function() {
            let r = await kit.one(ok, { opt: { toReply: () => ({ statusCode: 200, headers: { 'x-a': '1' } }) }, req: { headers: {} } })
            assert.deepEqual([r.status, r.headers['x-a']], [401, undefined])
        })

    })

})
