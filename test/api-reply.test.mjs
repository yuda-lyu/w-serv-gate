import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { PassThrough, Readable } from 'stream'
import { finished, pipeline } from 'stream/promises'
import Boom from '@hapi/boom'
import inert from '@hapi/inert'
import { AUTH, BIN_TYPE, F404, F500, F500_REPLY, brief, call, call2, genH2, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第4節第10至12步: 回覆之序列化、串流與送出; 5.1與5.2中與回覆有關之列


let SECRET = 'secret-text'
let circ = () => {
    let o = {}
    o.o = o
    return o
}


describe('api-reply', function() {
    let kit = useKit()

    let noSecret = (r) => {
        assert.equal(JSON.stringify([r.body, r.headers]).includes(SECRET), false, 'the reply has the error text')
        assert.equal(kit.texts().join().includes(SECRET), false, 'the log has the error text')
    }

    describe('values returned by the handler', function() {
        let rows = [
            ['a string', () => 'str', '200 str', 'text/html; charset=utf-8'],
            ['an empty string', () => '', '204', 'text/html; charset=utf-8'],
            ['a number', () => 5, '200 5', 'application/json; charset=utf-8'],
            ['false', () => false, '200 false', 'application/json; charset=utf-8'],
            ['null', () => null, '204', undefined],
            ['an array', () => [1, 'a'], '200 [1,"a"]', 'application/json; charset=utf-8'],
            ['an object', () => ({ a: '<b>' }), '200 {"a":"<b>"}', 'application/json; charset=utf-8'],
            ['an object with toJSON', () => ({ toJSON: () => ({ b: 1 }) }), '200 {"b":1}', 'application/json; charset=utf-8'],
            ['an object like a failure', () => ({ err: 'mine' }), '200 {"err":"mine"}', 'application/json; charset=utf-8'],
            ['a buffer', () => Buffer.from('bb'), '200 bb', 'application/octet-stream'],
        ]
        for (let [name, fun, reply, type] of rows) {
            it(`${name} is sent as hapi sends it`, async function() {
                let r = await kit.one(fun)
                assert.deepEqual([brief(r), r.headers['content-type'], r.result.kind], [reply, type, ''])
                assert.deepEqual(kit.logs, [])
                let server = kit.newServer()
                server.route({ method: 'GET', path: '/a', handler: fun })
                await server.start()
                let r0 = await call(server.info.port, 'GET', '/a')
                assert.deepEqual([brief(r0), r0.headers['content-type'], r0.headers['content-length']], [reply, type, r.headers['content-length']])
            })
        }

        it('what is set on h.response is kept', async function() {
            let r = await kit.one((q, h) => h.response({ a: 1 }).code(202).header('x-a', 'v').type('application/problem+json').state('ck', 'v1').etag('tg').vary('x-b'))
            assert.deepEqual([brief(r), r.headers['x-a'], r.headers['content-type'], r.headers.etag, r.headers['set-cookie'][0].startsWith('ck=v1'), r.result],
                ['202 {"a":1}', 'v', 'application/problem+json', '"tg"', true, { gate: 'login', kind: '', status: 202 }])
            assert.match(r.headers.vary, /x-b/)
        })

        it('spaces, replacer and suffix of the response and of the server are used', async function() {
            let v = { a: 1, b: 2 }
            assert.equal((await kit.one((q, h) => h.response(v).spaces(2))).body, JSON.stringify(v, null, 2))
            assert.equal((await kit.one((q, h) => h.response(v).replacer(['a']))).body, '{"a":1}')
            assert.equal((await kit.one((q, h) => h.response(v).suffix('\n'))).body, '{"a":1,"b":2}\n')
            let serverOpt = { routes: { json: { space: 4, replacer: ['b'], suffix: '!' } } }
            assert.equal((await kit.one(() => v, { serverOpt })).body, `${JSON.stringify(v, ['b'], 4)}!`)
            assert.equal((await kit.one((q, h) => h.response(v).spaces(1), { serverOpt })).body, `${JSON.stringify(v, ['b'], 1)}!`)
        })

        it('a failure made by the handler itself is not changed', async function() {
            let r = await kit.one((q, h) => h.response({ mine: 1 }).code(409))
            assert.deepEqual([brief(r), r.result], ['409 {"mine":1}', { gate: 'login', kind: '', status: 409 }])
            r = await kit.one((q, h) => h.response({ mine: 1 }).code(500))
            assert.deepEqual([brief(r), r.result], ['500 {"mine":1}', { gate: 'login', kind: '', status: 500 }])
            assert.deepEqual(kit.logs, [])
        })

        it('a redirect works', async function() {
            let r = await kit.one((q, h) => h.redirect('/b'))
            assert.deepEqual([r.status, r.headers.location, r.result.kind], [302, '/b', ''])
        })

        it('a takeover of pre is sent without the handler', async function() {
            let r = await kit.one(() => 'x', { options: { pre: [{ method: (q, h) => h.response({ early: 1 }).takeover() }] } })
            assert.deepEqual([brief(r), r.n], ['200 {"early":1}', 0])
        })

        it('the object is turned into text once, and inject gives that text', async function() {
            let n = 0
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'public', handler: () => ({ toJSON: () => ({ n: ++n }) }) }, noStart: true })
            await m.server.initialize()
            let r = await m.server.inject('/a')
            assert.deepEqual([n, r.result, r.payload, r.headers['content-type']], [1, '{"n":1}', '{"n":1}', 'application/json; charset=utf-8'])
        })

        it('304 and HEAD of an object', async function() {
            let handler = (q, h) => h.response({ a: 1 }).etag('t1')
            let r = await kit.one(handler, { req: { headers: { ...AUTH, 'if-none-match': '"t1"' } } })
            assert.deepEqual([r.status, r.body, r.result.kind], [304, '', ''])
            r = await kit.one(handler, { req: { headers: { ...AUTH, 'accept-encoding': 'gzip' } } })
            assert.equal(brief(r), '200 {"a":1}')
            let h = await r.m.call('HEAD', '/a', { headers: AUTH })
            assert.deepEqual([h.status, h.headers['content-length'], h.body], [200, '7', ''])
        })

    })

    describe('values that can not be turned into JSON', function() {
        let rows = {
            'a circular object': circ,
            'a BigInt inside': () => ({ a: 1n }),
            'a BigInt': () => 1n,
            'a function': () => () => 1,
            'toJSON that gives undefined': () => ({ toJSON: () => undefined }),
            'toJSON that throws': () => ({
                toJSON() {
                    throw new Error(SECRET)
                }
            }),
            'a getter that throws': () => Object.defineProperty({}, 'a', {
                enumerable: true,
                get() {
                    throw new Error(SECRET)
                }
            }),
            'a circular object with a status and a header': (q, h) => h.response(circ()).code(201).header('x-a', '1'),
        }
        for (let [name, fun] of Object.entries(rows)) {
            it(`${name}: 500 badResponse`, async function() {
                let r = await kit.one(fun)
                assert.deepEqual([brief(r), r.n, r.result], [F500_REPLY, 1, { gate: 'login', kind: 'badResponse', status: 500 }])
                assert.equal(r.headers['x-a'], undefined)
                assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason]), [['badResponse', 'the reply is not serializable']])
                noSecret(r)
            })
        }
    })

    describe('streams', function() {

        //part, 先送出一部分, 之後以act處理串流
        let part = (act, body = 'part') => () => {
            let s = new PassThrough()
            s.write(body)
            setTimeout(() => act(s), 30)
            return s
        }

        it('a finished stream is sent whole', async function() {
            let r = await kit.one(part((s) => s.end('done')))
            assert.deepEqual([brief(r), r.cut, r.result], ['200 partdone', undefined, { gate: 'login', kind: '', status: 200 }])
            assert.deepEqual(kit.logs, [])
        })

        it('a compressed stream is sent whole', async function() {
            let r = await kit.one((q, h) => h.response(part((s) => s.end('done'), 'z'.repeat(3000))()).type('text/plain'), { req: { headers: { ...AUTH, 'accept-encoding': 'gzip' } } })
            assert.deepEqual([r.status, r.headers['content-encoding'], r.cut, r.result.kind], [200, 'gzip', undefined, ''])
            assert.deepEqual(kit.logs, [])
        })

        it('an error in the middle: the connection is ended and it is logged once', async function() {
            let r = await kit.one(part((s) => s.destroy(new Error(SECRET))))
            assert.deepEqual([r.status, r.body, r.cut, r.result], [200, 'part', 'ECONNRESET', { gate: 'login', kind: 'sendFailed', status: 500 }])
            assert.deepEqual(kit.safes(), [{ kind: 'sendFailed', reason: 'the reply can not be sent', reasonCode: 'notSent', status: 500, route: 'GET /a', errType: 'Error' }])
            noSecret(r)
        })

        it('an error in the middle is recorded after the response event, with the error as hapi has completed it', async function() {
            for (let opt of [undefined, { external: true }]) { //紀錄由送出後之擴充點負責
                let seen = []
                let m = await kit.start({
                    attach: opt,
                    opt: { funLog: (label, { kind }, err) => seen.push([kind, err.isBoom]) },
                    after: (server) => server.events.on('response', () => seen.push('response')),
                    defs: { method: 'GET', path: '/a', gate: 'login', handler: part((s) => s.destroy(new Error('x'))) },
                })
                assert.equal((await m.call('GET', '/a', { headers: AUTH })).cut, 'ECONNRESET')
                await until(() => seen.length >= 2, 'the record')
                assert.deepEqual(seen, ['response', ['sendFailed', true]])
            }
        })

        it('closed before its end: the connection is ended, so the client does not take it as whole', async function() {
            let r = await kit.one(part((s) => s.destroy()))
            assert.deepEqual([r.status, r.body, r.cut, r.result], [200, 'part', 'ECONNRESET', { gate: 'login', kind: 'sendFailed', status: 499 }])
            assert.deepEqual(kit.safes(), [{ kind: 'sendFailed', reason: 'the stream is closed before its end', reasonCode: 'streamClosed', status: 200, route: 'GET /a' }])
        })

        it('already ended, closed or broken: 500, and it is logged once', async function() {
            let rows = {
                'read out, without autoDestroy': async () => {
                    let s = new Readable({
                        autoDestroy: false,
                        read() {
                            this.push('a')
                            this.push(null)
                        },
                    })
                    s.resume()
                    await new Promise((resolve) => s.on('end', resolve))
                    return s
                },
                'read out': async () => {
                    let s = Readable.from([Buffer.from('a')], { objectMode: false })
                    let text = ''
                    for await (let c of s) {
                        text += c
                    }
                    assert.equal(text, 'a')
                    return s
                },
                'closed': async () => {
                    let s = new PassThrough()
                    s.destroy()
                    await sleep(5)
                    return s
                },
                'broken': async () => {
                    let s = new PassThrough()
                    s.on('error', () => {})
                    s.destroy(new Error(SECRET))
                    await sleep(5)
                    return s
                },
            }
            for (let [name, fun] of Object.entries(rows)) {
                kit.logs.length = 0
                let r = await kit.one(fun)
                assert.ok([F500, F500_REPLY].includes(brief(r)), `${name}: ${brief(r)}`)
                assert.equal(kit.logs.length, 1, name)
                assert.ok(['handlerError', 'badResponse'].includes(r.result.kind), name)
                noSecret(r)
            }
        })

        it('closed between the handler and the reply: 500 badResponse', async function() {
            //hapi於處理函數返回時檢查一次; 其後於onPostHandler期間關閉或出錯者由關卡之出口擋下
            for (let [err, hasErr] of [[undefined, false], [new Error(SECRET), true]]) {
                kit.logs.length = 0
                let s = new PassThrough()
                s.on('error', () => {})
                let method = async (q, h) => {
                    s.destroy(err)
                    await sleep(5)
                    return h.continue
                }
                let r = await kit.one(() => s, { options: { ext: { onPostHandler: { method } } } })
                assert.deepEqual([brief(r), r.result.kind], [F500_REPLY, 'badResponse'])
                assert.deepEqual(kit.safes(), [{ kind: 'badResponse', reason: 'the stream is already ended', reasonCode: 'streamEnded', status: 500, route: 'GET /a', ...(hasErr ? { errType: 'Error' } : {}) }])
                noSecret(r)
            }
        })

        //attaches, 兩種掛入方式; records, 各筆紀錄之摘要(external掛入時之警告沒有摘要)
        let attaches = { 'self': undefined, 'external': { external: true } }
        let records = () => kit.safes().filter((v) => v !== undefined)
        for (let [mode, attach] of Object.entries(attaches)) {

            it(`${mode}, a stream given by pre and read by the handler: the handler gets its own error, the same as without the gate`, async function() {
                //處理函數自行讀取之串流不是回覆, 其例外維持原物件; 關卡只換掉回覆之串流所交出者
                let Fixed = class extends Error {
                    get data() {
                        return 1
                    }
                }
                let errs = {
                    'AbortSignal.timeout': async () => {
                        let signal = AbortSignal.timeout(1)
                        await until(() => signal.aborted, 'the signal')
                        return signal.reason
                    },
                    'abort()': () => {
                        let ctl = new AbortController()
                        ctl.abort()
                        return ctl.signal.reason
                    },
                    'an own class with a read-only property': () => Object.assign(new Fixed('m'), { code: 'E1' }),
                    'a frozen error': () => Object.freeze(new RangeError('m')),
                }
                let reads = {
                    'for await': async (s) => {
                        let text = ''
                        try {
                            for await (let c of s) {
                                text += c
                            }
                        }
                        finally { //串流出錯而結束, 仍須已讀到先送出之部分
                            assert.equal(text, 'part')
                        }
                    },
                    'pipeline': (s) => pipeline(s, new PassThrough().resume()),
                    'on error': (s) => new Promise((resolve, reject) => {
                        s.on('error', reject)
                        s.resume()
                    }),
                }
                for (let [name, make] of Object.entries(errs)) {
                    for (let [way, read] of Object.entries(reads)) {
                        let tag = `${name}, ${way}`
                        let err = await make()
                        let seen = []
                        let handler = async (q) => {
                            let { s } = q.pre
                            let reading = read(s)
                            until(() => s.readableLength === 0, 'the first part').then(() => s.destroy(err)) //已開始讀取
                            await reading.catch((e) => seen.push([e === err, e.name, e.code, Object.getPrototypeOf(e) === Object.getPrototypeOf(err)]))
                            return 'done'
                        }
                        let pre = [{ method: part(() => {}), assign: 's' }]
                        let server = kit.newServer()
                        server.route({ method: 'GET', path: '/a', options: { pre }, handler })
                        await server.start()
                        assert.equal(brief(await call(server.info.port, 'GET', '/a')), '200 done', tag)
                        assert.equal(brief(await kit.one(handler, { attach, options: { pre } })), '200 done', tag)
                        assert.deepEqual(seen, [[true, err.name, err.code, true], [true, err.name, err.code, true]], tag)
                    }
                }
                assert.deepEqual(records(), [])
            })

            it(`${mode}, a stream given by pre whose error is handled by a listener that removes itself: the handler reads the rest, the same as without the gate`, async function() {
                let seen = []
                let make = () => {
                    let s = new PassThrough({ autoDestroy: false })
                    let f = () => s.off('error', f)
                    s.on('error', f)
                    s.count = () => [s.listenerCount('error'), s.listenerCount('error', f), s.listenerCount('data')]
                    s.write('head,')
                    return s
                }
                let handler = async (q) => {
                    let { s } = q.pre
                    let text = ''
                    s.on('data', (c) => {
                        text += c
                    })
                    seen.push(s.count()) //關卡所加之監聽不計入
                    await until(() => text !== '', 'the first part')
                    s.emit('error', new RangeError('x'))
                    s.end('tail')
                    await until(() => s.readableEnded || s.destroyed, 'the end')
                    seen.push(s.count())
                    return text
                }
                let pre = [{ method: make, assign: 's' }]
                let server = kit.newServer()
                server.route({ method: 'GET', path: '/a', options: { pre }, handler })
                await server.start()
                assert.equal(brief(await call(server.info.port, 'GET', '/a')), '200 head,tail')
                assert.equal(brief(await kit.one(handler, { attach, options: { pre } })), '200 head,tail')
                assert.deepEqual([seen, records()], [[[1, 1, 1], [0, 0, 1], [1, 1, 1], [0, 0, 1]], []])
            })
        }

        describe('a stream whose error is passed on by emit before the reply is sent', function() {
            //以emit轉交者, 串流自己不會銷毀. gap為到達出口前之非同步空檔, act於其間執行
            let turns = async () => {
                for (let i = 0; i < 5; i++) {
                    await new Promise((resolve) => setImmediate(resolve))
                }
            }
            let gap = (act) => async (q, h) => {
                await act()
                await turns()
                return h.continue
            }
            let give = (make) => ({ handler: () => make() })
            let places = {
                'an own onPreResponse registered before attach': (make, act) => ({ ...give(make), before: (server) => server.ext('onPreResponse', gap(act)) }),
                'an own onPostHandler registered before attach': (make, act) => ({ ...give(make), before: (server) => server.ext('onPostHandler', gap(act)) }),
                'an own onPostHandler registered after attach': (make, act) => ({ ...give(make), after: (server) => server.ext('onPostHandler', gap(act)) }),
                'the onPostHandler of the route': (make, act) => ({ ...give(make), options: { ext: { onPostHandler: { method: gap(act) } } } }),
                'the handler, with a stream made by pre': (make, act) => ({
                    options: { pre: [{ method: () => make(), assign: 's' }] },
                    handler: async (q) => {
                        await act()
                        await turns()
                        return q.pre.s
                    },
                }),
            }
            //ways, 各種轉交: [建立回覆之串流而回傳使其出錯之函數, 紀錄之errType]
            let ways = {
                'emit': [(s) => () => s.emit('error', new RangeError(SECRET)), 'RangeError'],
                'emit, by a stream that is piped into it': [(s) => {
                    let from = new PassThrough()
                    from.on('error', (err) => s.emit('error', err))
                    from.pipe(s)
                    return () => from.destroy(new RangeError(SECRET))
                }, 'RangeError'],
                'emit, with a value that can not be read': [(s) => () => {
                    let { proxy, revoke } = Proxy.revocable(new Error(SECRET), {})
                    revoke()
                    s.emit('error', proxy)
                }, 'Error'],
            }

            for (let [mode, attach] of Object.entries(attaches)) {
                for (let [place, build] of Object.entries(places)) {
                    it(`${mode}, during ${place}: 500 badResponse with one record`, async function() {
                        for (let [way, [set, errType]] of Object.entries(ways)) {
                            kit.logs.length = 0
                            let s
                            let act
                            let make = () => {
                                s = new PassThrough()
                                s.write('part')
                                act = set(s)
                                return s
                            }
                            let { handler, ...cfg } = build(make, () => act())
                            let r = await kit.one(handler, { attach, ...cfg })
                            assert.deepEqual([brief(r), r.result, s.destroyed], [F500_REPLY, { gate: 'login', kind: 'badResponse', status: 500 }, true], way)
                            assert.deepEqual(records().map((v) => [v.kind, v.reason, v.status, v.errType]), [['badResponse', 'the stream is already ended', 500, place.endsWith('made by pre') && way.endsWith('read') ? undefined : errType]], way) //pre之值所交出者維持原物件, 此種讀不到其類別
                            noSecret(r)
                        }
                    })
                }

                it(`${mode}, a listener of its own handles the error, or the stream can not be destroyed: the reply is the stream as before`, async function() {
                    let odd = (s) => {
                        let { destroy } = s
                        s.destroy = () => {
                            throw new Error(SECRET)
                        }
                        return () => {
                            s.destroy = destroy
                        }
                    }
                    let rows = {
                        'on': (s) => s.on('error', () => {}),
                        'once': (s) => s.once('error', () => {}),
                        'on, removed by itself': (s) => {
                            let f = () => s.off('error', f)
                            s.on('error', f)
                        },
                        'finished with its cleanup': (s) => finished(s, { cleanup: true }).catch(() => {}),
                        'destroy that throws': odd,
                    }
                    for (let [place, build] of Object.entries(places)) {
                        for (let [name, own] of Object.entries(rows)) {
                            let s
                            let undo
                            let make = () => {
                                s = new PassThrough()
                                undo = own(s)
                                return s
                            }
                            let act = () => {
                                s.emit('error', new RangeError(SECRET))
                                if (name.startsWith('destroy')) {
                                    undo()
                                }
                                s.end('done')
                            }
                            let { handler, ...cfg } = build(make, act)
                            let r = await kit.one(handler, { attach, ...cfg })
                            assert.deepEqual([brief(r), r.result.kind, records()], ['200 done', '', []], `${place}, ${name}`)
                        }
                    }
                })
            }
        })

        it('a stream put into several replies is prepared only once', async function() {
            let seen = []
            let again = (q, h) => {
                let { source } = q.response
                seen.push([source.emit, source.listenerCount('error')])
                return h.response(source).takeover()
            }
            for (let attach of Object.values(attaches)) {
                seen.length = 0
                let look = (q, h) => {
                    again(q, h)
                    return h.continue
                }
                let r = await kit.one(part((s) => s.end('done')), { attach, before: (server) => server.ext('onPreResponse', look), options: { ext: { onPostHandler: { method: again } } } })
                assert.equal(brief(r), '200 partdone')
                assert.deepEqual([seen.length, seen[1][0] === seen[0][0], seen[1][1] - seen[0][1]], [2, true, 0])
            }
        })

        it('an object mode stream is refused by hapi: 500 handlerError', async function() {
            let r = await kit.one(() => Readable.from(['x']))
            assert.deepEqual([brief(r), r.result.kind, kit.logs.length], [F500, 'handlerError', 1])
        })

        it('a client that leaves in the middle is quiet on the console, and the stream is closed', async function() {
            let stream
            let r = await kit.one(() => {
                stream = new PassThrough()
                stream.write('p')
                return stream
            }, { req: { headers: AUTH, leave: () => until(() => stream !== undefined && stream.readableLength === 0) } }) //第一段已送出後才離開
            assert.equal(r.status, 'HANG')
            assert.deepEqual(r.result, { gate: 'login', kind: 'aborted', status: 499 })
            await until(() => stream.destroyed)
            assert.deepEqual(kit.logs, [])
        })

        it('closed before the headers are sent: only a reply with a body is a failure', async function() {
            //cookie之autoValue於關卡出口之後、送出標頭之前執行, 於此時關閉串流
            let s
            let make = () => {
                s = new PassThrough()
                s.write('part')
                return s
            }
            let autoValue = async () => {
                s.destroy()
                await sleep(5)
                return 'v'
            }
            let m = await kit.start({
                before: (server) => server.state('s', { autoValue }),
                defs: [
                    { method: 'GET', path: '/s', gate: 'public', handler: make },
                    { method: 'GET', path: '/e', gate: 'public', handler: (q, h) => h.response(make()).etag('t1') },
                    { method: 'GET', path: '/n', gate: 'public', handler: (q, h) => h.response(make()).code(204) },
                ]
            })
            assert.equal((await m.call('HEAD', '/s')).status, 200)
            assert.equal((await m.call('GET', '/e', { headers: { 'if-none-match': '"t1"' } })).status, 304)
            assert.equal((await m.call('GET', '/n')).status, 204)
            await until(() => m.results.length === 3)
            assert.deepEqual([m.results.map((v) => v.kind), kit.logs], [['', '', ''], []])
            assert.equal((await m.call('GET', '/s')).status, 'ECONNRESET')
            await until(() => m.results.length === 4)
            assert.equal(m.results[3].kind, 'sendFailed')
        })

        it('a handler that ends the connection and closes its stream at once is the same as a client that leaves', async function() {
            //串流之close早於hapi得知連線已中斷, 此時只有回覆之destroyed為true
            let r = await kit.one((q) => {
                let s = part(() => {
                    s.destroy()
                    q.raw.res.destroy()
                })()
                return s
            })
            assert.deepEqual([r.cut, r.result], ['ECONNRESET', { gate: 'login', kind: 'aborted', status: 499 }])
            assert.deepEqual(kit.logs, [])
        })

        it('on HTTP/2 a stream that breaks or closes before its end is not taken as whole by the client', async function() {
            let toss = (s) => s.destroy(new Error(SECRET))
            let shut = (s) => s.destroy()
            let sized = (act) => (q, h) => h.response(part(act)()).bytes(100)
            let row = (handler, reason, status) => ({ handler, reason, status })
            let rows = {
                '/broken': row(part(toss), 'the reply can not be sent', 500),
                '/broken-sized': row(sized(toss), 'the reply can not be sent', 500),
                '/closed': row(part(shut), 'the stream is closed before its end', 499),
                '/closed-sized': row(sized(shut), 'the stream is closed before its end', 499),
            }
            let m = await kit.start({ serverOpt: genH2(), defs: Object.entries(rows).map(([path, { handler }]) => ({ method: 'GET', path, gate: 'login', handler })) })
            for (let [path, { reason, status }] of Object.entries(rows)) {
                kit.logs.length = 0
                m.results.length = 0
                let r = await call2(m.port, 'GET', path, { headers: AUTH })
                assert.deepEqual([r.status, r.body, r.cut, r.rst], [200, 'part', 'ERR_HTTP2_STREAM_ERROR', 2], path)
                await until(() => m.results.length > 0 && kit.logs.length > 0, path)
                await sleep(20)
                assert.deepEqual(m.results, [{ gate: 'login', kind: 'sendFailed', status }], path)
                assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason]), [['sendFailed', reason]], path)
                noSecret(r)
            }
        })

        it('on HTTP/2 a finished stream, HEAD, 304 and 204 end normally, and a client that leaves is quiet', async function() {
            let stream
            let m = await kit.start({
                serverOpt: genH2(),
                defs: [
                    { method: 'GET', path: '/s', gate: 'public', handler: part((s) => s.end('done')) },
                    { method: 'GET', path: '/x', gate: 'public', handler: part((s) => s.destroy(new Error(SECRET))) },
                    { method: 'GET', path: '/e', gate: 'public', handler: (q, h) => h.response(part((s) => s.destroy())()).etag('t1') },
                    { method: 'GET', path: '/n', gate: 'public', handler: (q, h) => h.response(part((s) => s.destroy())()).code(204) },
                    {
                        method: 'GET',
                        path: '/w',
                        gate: 'public',
                        handler: () => {
                            stream = part(() => {})()
                            return stream
                        }
                    },
                ],
            })
            for (let [method, path, headers, status, body] of [['GET', '/s', {}, 200, 'partdone'], ['HEAD', '/s', {}, 200, ''], ['HEAD', '/x', {}, 200, ''], ['GET', '/e', { 'if-none-match': '"t1"' }, 304, ''], ['GET', '/n', {}, 204, '']]) {
                let r = await call2(m.port, method, path, { headers })
                assert.deepEqual([r.status, r.body, r.cut, r.rst], [status, body, undefined, 0], `${method} ${path}`)
            }
            await sleep(60)
            assert.deepEqual([m.results.map((v) => v.kind), kit.logs], [['', '', '', '', ''], []])

            m.results.length = 0
            await call2(m.port, 'GET', '/w', { leave: () => until(() => stream !== undefined && stream.readableLength === 0) })
            await until(() => m.results.length > 0 && stream.destroyed)
            assert.deepEqual([m.results, kit.logs], [[{ gate: 'public', kind: 'aborted', status: 499 }], []])
        })

        //modes, 兩種協定: [名稱, 送出請求, 是否為不完整之回覆]
        let modes = [
            ['HTTP/1.1', (m, path, opt) => m.call('GET', path, opt), (r) => r.status === 'ECONNRESET' || r.cut === 'ECONNRESET'],
            ['HTTP/2', (m, path, opt) => call2(m.port, 'GET', path, opt), (r) => r.rst === 2],
        ]
        for (let [mode, ask, isBroken] of modes) {
            let serverOpt = () => mode === 'HTTP/2' ? genH2() : undefined

            it(`${mode}: a stream that breaks before anything is sent ends the request at once, and its error is logged`, async function() {
                //hapi於出口之後仍有非同步之工作者(加密cookie、使用端之onPreResponse), 串流可於其間出錯
                let fp = fileURLToPath(new URL('./no-such-file.txt', import.meta.url))
                let wait = (server) => server.ext('onPreResponse', async (q, h) => {
                    await sleep(20)
                    return h.continue
                })
                let iron = (server) => server.state('sid', { encoding: 'iron', password: 'p'.repeat(40), isSecure: false })
                let rows = {
                    'nothing in between': [{}, () => fs.createReadStream(fp)],
                    'an encrypted cookie': [{ before: iron }, (q, h) => h.response(fs.createReadStream(fp)).state('sid', { a: 1 })],
                    'an own onPreResponse': [{ after: wait }, () => fs.createReadStream(fp)],
                }
                for (let [name, [cfg, handler]] of Object.entries(rows)) {
                    kit.logs.length = 0
                    let m = await kit.start({ ...cfg, serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                    let r = await ask(m, '/a', { headers: AUTH })
                    assert.deepEqual([isBroken(r), r.body || ''], [true, ''], name)
                    await until(() => m.results.length > 0 && kit.logs.length > 0, name)
                    await sleep(20)
                    assert.deepEqual(m.results, [{ gate: 'login', kind: 'sendFailed', status: 500 }], name)
                    assert.deepEqual(kit.safes(), [{ kind: 'sendFailed', reason: 'the reply can not be sent', reasonCode: 'notSent', status: 500, route: 'GET /a', errType: 'Error', errCode: 'ENOENT' }], name)
                }
            })

            it(`${mode}: a stream replaced by an own onPreResponse is no longer watched`, async function() {
                //hapi於換掉回覆時關閉原串流; 關閉時另出錯者亦與新回覆無關
                let toss = (reason, cb) => cb(new Error(SECRET))
                let rows = {
                    'closed': () => part(() => {})(),
                    'closed with an error': () => new PassThrough({ destroy: toss }),
                }
                for (let [name, handler] of Object.entries(rows)) {
                    let old
                    let after = (server) => server.ext('onPreResponse', (q, h) => {
                        old = q.response.source
                        return h.response(part((s) => s.end('done'), 'other-')()).code(203)
                    })
                    let m = await kit.start({ after, serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                    let r = await ask(m, '/a', { headers: AUTH })
                    assert.deepEqual([brief(r), r.cut, old.destroyed], ['203 other-done', undefined, true], name)
                    await until(() => m.results.length > 0, name)
                    await sleep(20)
                    assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: '', status: 203 }], []], name)
                }
            })

            for (let [way, wait] of [['at once', null], ['after waiting', () => sleep(30)]]) {
                it(`${mode}: a stream put into another reply ${way} by an own onPreResponse is still watched`, async function() {
                    //如為加上標頭而重新包裝: 送出者仍是同一串流, 不完整時請求端須看得出來
                    let missing = fileURLToPath(new URL('./no-such-file.txt', import.meta.url))
                    let late = 'the reply can not be sent'
                    //sent, 第一段確已交給hapi送出之後才以act處理串流
                    let sent = (act) => () => {
                        let s = new PassThrough()
                        s.write('part')
                        until(() => s.readableLength === 0, 'the first part').then(() => act(s))
                        return s
                    }
                    let rows = {
                        'whole': [sent((s) => s.end('done')), 'partdone', '', 203],
                        'broken in the middle': [sent((s) => s.destroy(new Error(SECRET))), 'part', late, 500],
                        'closed in the middle': [sent((s) => s.destroy()), 'part', 'the stream is closed before its end', 499],
                        'broken before anything is sent': [() => fs.createReadStream(missing), '', late, 500],
                    }
                    for (let [name, [handler, body, reason, status]] of Object.entries(rows)) {
                        kit.logs.length = 0
                        let after = (server) => server.ext('onPreResponse', async (q, h) => {
                            if (wait !== null) {
                                await wait()
                            }
                            return h.response(q.response.source).code(203)
                        })
                        let m = await kit.start({ after, serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                        let r = await ask(m, '/a', { headers: AUTH })
                        let isWhole = reason === ''
                        assert.deepEqual([r.body || '', isBroken(r)], [body, !isWhole], name)
                        await until(() => m.results.length > 0 && kit.logs.length === (isWhole ? 0 : 1), name)
                        await sleep(20)
                        assert.deepEqual(m.results, [{ gate: 'login', kind: isWhole ? '' : 'sendFailed', status }], name)
                        //提早關閉者, 紀錄之狀態碼為目前之回覆所用者
                        assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason, v.status]), isWhole ? [] : [['sendFailed', reason, status === 499 ? 203 : 500]], name)
                    }
                })
            }

            it(`${mode}: a stream that breaks in the middle with a Boom of 4xx is not sent whole, whoever gave it`, async function() {
                //標頭已送出, 例外之狀態碼沒有送出, 故與一般之錯誤相同, 不是請求端離開; 4xx之例外只交出安全之欄位
                let errs = {
                    'Error': () => new Error('gone'),
                    'Boom 404': () => Boom.notFound('gone', { a: SECRET }),
                    'Boom 413': () => Boom.entityTooLarge('gone', { a: SECRET }),
                    'a frozen TypeError': () => Object.freeze(new TypeError('gone')),
                    'a frozen Boom 404': () => Object.freeze(Boom.notFound('gone')),
                    'an Error that is not extensible': () => Object.preventExtensions(new Error('gone')),
                    'an Error with a read-only output': () => Object.defineProperty(new Error('gone'), 'output', { value: 1 }),
                    'an Error with a read-only isBoom': () => Object.defineProperty(new Error('gone'), 'isBoom', { value: false }),
                    'a text': () => 'gone',
                    'an object': () => ({ message: 'gone' }),
                }
                for (let [name, make] of Object.entries(errs)) {
                    let give = () => {
                        let s = new PassThrough()
                        s.write('part')
                        until(() => s.readableLength === 0, 'the first part').then(() => s.destroy(make()))
                        return s
                    }
                    let after = (server) => server.ext('onPreResponse', (q, h) => h.response(give()))
                    let before = (server) => server.ext('onPreResponse', (q, h) => h.response(give()).takeover()) //先於關卡之出口, 出口不執行
                    for (let [who, cfg, handler] of [['the handler', {}, give], ['an own onPreResponse', { after }, () => 'x'], ['an own onPreResponse before attach, by takeover', { before }, () => 'x']]) {
                        let tag = `${name} by ${who}`
                        let seen = []
                        let opt = { funLog: (label, { kind, reason, status }, detail) => seen.push([kind, reason, status, detail.message, detail.name, detail.data]) }
                        let m = await kit.start({ ...cfg, opt, serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                        let r = await ask(m, '/a', { headers: AUTH })
                        assert.equal(brief(r), '200 part', tag)
                        await until(() => m.results.length > 0 && seen.length > 0, tag)
                        await sleep(20)
                        assert.deepEqual(m.results, [{ gate: 'login', kind: 'sendFailed', status: 500 }], tag)
                        let type = name.endsWith('TypeError') && who === 'the handler' ? 'TypeError' : 'Error' //經過出口者取原例外, 其餘為hapi所得者
                        assert.deepEqual(seen.map((v) => v.slice(0, 5)), [['sendFailed', 'the reply can not be sent', 500, 'gone', type]], tag)
                        assert.equal(JSON.stringify(seen).includes(SECRET), false, tag)
                    }
                }
            })

            it(`${mode}: a Boom of 4xx thrown by an own onPreResponse before anything is sent is a reply, not a failure`, async function() {
                let after = (server) => server.ext('onPreResponse', () => {
                    throw Boom.notFound('gone')
                })
                let m = await kit.start({ after, serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'x' } })
                let r = await ask(m, '/a', { headers: AUTH })
                assert.equal(brief(r), '404 {"statusCode":404,"error":"Not Found","message":"gone"}')
                await until(() => m.results.length > 0, 'the result')
                await sleep(20)
                assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: '', status: 404 }], []])
            })

            it(`${mode}: a stream put into another reply that has no body is not a failure when it ends early`, async function() {
                //204與304於hapi送出標頭時才定, 且只寫在新回覆上; 於cookie之autoValue內關閉, 即在出口之後、送出標頭之前
                let rows = {
                    'code 204': [{}, (res) => res.code(204), 204],
                    'etag': [{ 'if-none-match': '"t1"' }, (res) => res.etag('t1'), 304],
                }
                for (let [name, [headers, set, status]] of Object.entries(rows)) {
                    for (let err of [undefined, new Error(SECRET)]) {
                        let s
                        let autoValue = async () => {
                            s.destroy(err)
                            await sleep(5)
                            return 'v'
                        }
                        let handler = () => {
                            s = part(() => {})()
                            return s
                        }
                        let m = await kit.start({
                            before: (server) => server.state('s', { autoValue }),
                            after: (server) => server.ext('onPreResponse', (q, h) => set(h.response(q.response.source))),
                            serverOpt: serverOpt(),
                            defs: { method: 'GET', path: '/a', gate: 'login', handler },
                        })
                        let r = await ask(m, '/a', { headers: { ...AUTH, ...headers } })
                        assert.deepEqual([r.status, r.rst || 0, r.isHang], [status, 0, undefined], name)
                        await until(() => m.results.length > 0, name)
                        await sleep(20)
                        assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: '', status }], []], name)
                    }
                }
            })

            it(`${mode}: an error after the whole stream is read is not a failure`, async function() {
                let handler = () => new Readable({
                    read() {
                        this.push('whole')
                        this.push(null)
                    },
                    destroy: (reason, cb) => cb(new Error(SECRET)), //讀完後自動關閉時出錯
                })
                let m = await kit.start({ serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                let r = await ask(m, '/a', { headers: AUTH })
                assert.deepEqual([brief(r), r.cut, r.rst || 0], ['200 whole', undefined, 0])
                await until(() => m.results.length > 0)
                await sleep(20)
                assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: '', status: 200 }], []])
            })

            it(`${mode}: a handler that ends the reply by itself and then closes or breaks its stream is not a failure`, async function() {
                //回覆已結束而串流沒有讀完: 內容由處理函數自己負責
                for (let err of [undefined, new Error(SECRET)]) {
                    let handler = (q) => {
                        let s = part(() => {
                            q.raw.res.end()
                            s.destroy(err)
                        })()
                        return s
                    }
                    let m = await kit.start({ serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                    let r = await ask(m, '/a', { headers: AUTH })
                    assert.deepEqual([brief(r), r.cut, r.rst || 0], ['200 part', undefined, 0])
                    await until(() => m.results.length > 0)
                    await sleep(20)
                    assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: '', status: 200 }], []])
                }
            })

            it(`${mode}: a client that leaves is aborted, also when closing the stream then fails`, async function() {
                let stream
                let handler = () => {
                    stream = new PassThrough({ destroy: (reason, cb) => cb(new Error(SECRET)) })
                    stream.write('p')
                    return stream
                }
                let m = await kit.start({ serverOpt: serverOpt(), defs: { method: 'GET', path: '/a', gate: 'login', handler } })
                await ask(m, '/a', { headers: AUTH, leave: () => until(() => stream !== undefined && stream.readableLength === 0) })
                await until(() => m.results.length > 0 && stream.destroyed)
                await sleep(20)
                assert.deepEqual([m.results, kit.logs], [[{ gate: 'login', kind: 'aborted', status: 499 }], []])
            })
        }

        it('HEAD, 304 and range of a stream are not failures', async function() {
            let bytes = () => Readable.from([Buffer.from('0123456789')], { objectMode: false })
            let m = await kit.start({
                defs: [
                    { method: 'GET', path: '/s', gate: 'public', handler: part((s) => s.end('done')) },
                    { method: 'GET', path: '/e', gate: 'public', handler: (q, h) => h.response(part((s) => s.end('x'))()).etag('t1') },
                    { method: 'GET', path: '/r', gate: 'public', handler: (q, h) => h.response(bytes()).bytes(10) },
                    { method: 'GET', path: '/n', gate: 'public', handler: (q, h) => h.response(part((s) => s.end('x'))()).code(204) },
                ]
            })
            assert.equal((await m.call('HEAD', '/s')).status, 200)
            assert.equal((await m.call('GET', '/e', { headers: { 'if-none-match': '"t1"' } })).status, 304)
            let r = await m.call('GET', '/r', { headers: { range: 'bytes=2-4' } })
            assert.deepEqual([r.status, r.body, r.headers['content-range'], r.cut], [206, '234', 'bytes 2-4/10', undefined])
            assert.equal((await m.call('GET', '/n')).status, 204)
            await until(() => m.results.length === 4)
            await sleep(60)
            assert.deepEqual(kit.logs, [])
            assert.deepEqual(m.results.map((v) => v.kind), ['', '', '', ''])
        })

    })

    describe('failures after the reply is made', function() {

        it('a header value that is not legal: 500 without that value', async function() {
            let r = await kit.one((q, h) => h.response({ a: 1 }).header('x-a', `v\n${SECRET}`))
            assert.deepEqual([r.status, r.result], [500, { gate: 'login', kind: 'sendFailed', status: 500 }])
            assert.equal(r.headers['x-a'], undefined)
            assert.deepEqual(kit.safes().map((v) => [v.kind, v.reason, v.status]), [['sendFailed', 'the reply can not be sent', 500]])
            noSecret(r)
        })

        it('an onPreResponse of the server added later that throws: reported as sendFailed', async function() {
            let after = (s) => s.ext('onPreResponse', () => {
                throw new Error(SECRET)
            })
            let r = await kit.one(() => 'x', { after })
            assert.deepEqual([r.status, r.result.kind, kit.safes()[0].kind], [500, 'sendFailed', 'sendFailed'])
            assert.deepEqual([r.result.status, kit.logs.length], [500, 1])
            noSecret(r)
        })

        //自行回覆之5xx已正常送出, 不是送出失敗; 以raw.res自行接手者(h.abandon、h.close)沒有回覆物件, 亦不是請求端離開
        let takeOver = (end) => (q, h) => {
            q.raw.res.writeHead(503)
            q.raw.res.write('own')
            return end(q, h)
        }
        let rows = {
            'gives another reply of 503': [() => 'x', (q, h) => h.response({ msg: 'maintenance' }).code(503), '503 {"msg":"maintenance"}', 503],
            'wraps the same stream again as 500': [() => Readable.from([Buffer.from('whole')], { objectMode: false }), (q, h) => h.response(q.response.source).code(500), '500 whole', 500],
            'writes to raw.res and returns h.abandon': [() => 'x', takeOver((q, h) => {
                setTimeout(() => q.raw.res.end(), 50) //於hapi結束本請求之後才送完
                return h.abandon
            }), '503 own', 0],
            'writes to raw.res and returns h.close': [() => 'x', takeOver((q, h) => h.close), '503 own', 0],
        }
        for (let [name, [handler, method, reply, status]] of Object.entries(rows)) {
            for (let verb of ['GET', 'POST']) {
                it(`an onPreResponse of the server added later that ${name}, ${verb}: not a failure`, async function() {
                    let r = await kit.one(handler, { method: verb, after: (s) => s.ext('onPreResponse', method) })
                    await sleep(20)
                    assert.deepEqual([brief(r), r.result, kit.logs], [reply, { gate: 'login', kind: '', status }, []])
                })
            }
        }

    })

    describe('an own onPreResponse registered before attach', function() {
        //早於關卡之出口: 自行接手回覆者, 關卡只給狀態碼, 不記錄; 沒有接手者照常經過出口
        let toss = () => {
            throw new Error(SECRET)
        }
        let page = (q, h) => h.response('<page>').code(q.response.isBoom ? 500 : 200).takeover()
        let rows = {
            'takes over a good reply': [() => 'x', page, '200 <page>', { gate: 'login', kind: '', status: 200 }],
            'takes over a failure with an error page': [toss, page, '500 <page>', { gate: 'login', kind: '', status: 500 }],
            'throws a Boom': [toss, () => {
                throw Boom.notFound('gone')
            }, '404 {"statusCode":404,"error":"Not Found","message":"gone"}', { gate: 'login', kind: '', status: 404 }],
            'does nothing': [toss, (q, h) => h.continue, F500, { gate: 'login', kind: 'handlerError', status: 500 }],
        }
        for (let [name, [handler, method, reply, result]] of Object.entries(rows)) {
            for (let verb of ['GET', 'POST']) {
                it(`that ${name}, ${verb}`, async function() {
                    let seen = []
                    let r = await kit.one(handler, { method: verb, before: (server) => server.ext('onPreResponse', method), opt: { funLog: (label, safe) => seen.push(safe.kind) } })
                    await sleep(20)
                    assert.deepEqual([brief(r), r.result, seen], [reply, result, result.kind === '' ? [] : [result.kind]])
                })
            }
        }
    })

    describe('files and ranges by inert', function() {
        let fd = fileURLToPath(new URL('./_tmp/api-reply/', import.meta.url))
        before(() => {
            fs.rmSync(fd, { recursive: true, force: true })
            fs.mkdirSync(fd, { recursive: true })
            fs.writeFileSync(path.join(fd, 'a.txt'), '0123456789')
        })
        after(() => {
            fs.rmSync(fd, { recursive: true, force: true })
        })

        let open = () => kit.start({
            before: (s) => s.register(inert),
            defs: [
                { method: 'GET', path: '/files/{p*}', gate: 'login', handler: { directory: { path: fd } } },
                { method: 'GET', path: '/one', gate: 'login', handler: (q, h) => h.file(path.join(fd, 'a.txt'), { confine: false }) },
            ],
        })

        it('whole files, 304, HEAD and missing files', async function() {
            let m = await open()
            for (let p of ['/files/a.txt', '/one']) {
                let r = await m.call('GET', p, { headers: AUTH })
                assert.deepEqual([brief(r), r.headers['content-length']], ['200 0123456789', '10'])
                assert.equal((await m.call('GET', p, { headers: { ...AUTH, 'if-none-match': r.headers.etag } })).status, 304)
                assert.equal((await m.call('HEAD', p, { headers: AUTH })).status, 200)
            }
            assert.equal(brief(await m.call('GET', '/files/none.txt', { headers: AUTH })), F404)
            assert.deepEqual(kit.logs, [])
        })

        it('a range is 206 and one outside the file is 416', async function() {
            let m = await open()
            for (let p of ['/files/a.txt', '/one']) {
                m.results.length = 0
                let ask = (range) => m.call('GET', p, { headers: { ...AUTH, range } })
                let r = await ask('bytes=2-4')
                assert.deepEqual([r.status, r.body, r.headers['content-range']], [206, '234', 'bytes 2-4/10'])
                for (let range of ['bytes=99-', 'bytes=5-1', 'x']) {
                    //416於出口之後才由hapi產生, 本體為hapi之固定文字, 不經toReply(README之界限)
                    r = await ask(range)
                    assert.deepEqual([brief(r), r.headers['content-range']], ['416 {"statusCode":416,"error":"Requested Range Not Satisfiable","message":"Requested Range Not Satisfiable"}', 'bytes */10'])
                }
                await until(() => m.results.length === 4)
                assert.deepEqual(m.results.map((v) => [v.kind, v.status]), [['', 206], ['', 416], ['', 416], ['', 416]])
            }
            assert.deepEqual(kit.logs, [])
        })

        it('a range without a token is refused', async function() {
            let m = await open()
            assert.equal((await m.call('GET', '/files/a.txt', { headers: { range: 'bytes=99-' } })).status, 401)
        })

    })

    it('a handler that ends the raw response itself is not handled by the gate, and does not hang the server', async function() {
        //界限: 直接使用req.raw者不經出口
        let m = await kit.start({
            defs: [
                {
                    method: 'POST',
                    path: '/raw',
                    gate: 'login',
                    handler: (q) => {
                        q.raw.res.end('raw')
                    }
                },
                { method: 'GET', path: '/ok', gate: 'login', handler: () => 'ok' },
            ]
        })
        let r = await m.call('POST', '/raw', { headers: { ...AUTH, ...BIN_TYPE }, body: 'x' })
        assert.equal(brief(r), '200 raw')
        assert.equal(brief(await m.call('GET', '/ok', { headers: AUTH })), '200 ok')
    })

})
