import assert from 'assert/strict'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { PassThrough, Readable } from 'stream'
import holdStream from '../src/holdStream.mjs'
import { call, sleep, until, useKit } from './tools/gateKit.mjs'


//公開函數holdStream(README〈處理函數所回傳之串流〉): 用於沒有關卡之hapi伺服器
//沒有被接住之例外由mocha判為該案失敗


describe('api-holdStream', function() {
    let kit = useKit()
    let missing = fileURLToPath(new URL('./_tmp/not-there', import.meta.url))

    //run, 處理函數回傳make之結果, 取得結果時即呼叫holdStream; wait為true者於交給hapi送出之前等act執行完
    let run = async (make, act, wait) => {
        let out = null
        let server = kit.newServer({ debug: false })
        let isReady = false
        server.route({
            method: 'GET',
            path: '/a',
            handler: (req, h) => {
                let r = make(h)
                out = { held: holdStream(r), src: r.source ?? r }
                if (wait) {
                    act(out.src)
                    setTimeout(() => {
                        isReady = true
                    }, 20)
                }
                return r
            },
        })
        server.route({ method: 'GET', path: '/next', handler: () => 'next' })
        server.ext('onPreResponse', async (req, h) => {
            if (wait && req.path === '/a') {
                await until(() => isReady, 'the act')
            }
            return h.continue
        })
        await server.start()
        let port = server.info.port
        let ask = call(port, 'GET', '/a', { ms: 3000 })
        if (!wait) {
            await until(() => out !== null && out.src.listenerCount('end') > 0, 'the pipe of hapi')
            act(out.src)
        }
        let r = await ask
        assert.equal((await call(port, 'GET', '/next')).body, 'next')
        return { ...r, ...out }
    }

    let boom = () => new Error('boom')
    let MAKES = {
        'a stream': () => new PassThrough(),
        'a reply with a stream': (h) => h.response(new PassThrough()),
        'a reply with a stream that is compressed': (h) => h.response(new PassThrough()).type('text/plain'),
    }

    //ACTS, [對串流之動作, 用戶端所得]: 出錯者中斷連線, 沒有例外而關閉者結束回覆
    let ACTS = {
        'destroy with an error': [(s) => s.destroy(boom()), 'ECONNRESET'],
        'emit of an error': [(s) => s.emit('error', boom()), 'ECONNRESET'],
        'two errors': [(s) => {
            s.emit('error', boom())
            s.emit('error', new Error('boom 2'))
        }, 'ECONNRESET'],
        'an error that is frozen': [(s) => s.destroy(Object.freeze(boom())), 'ECONNRESET'],
        'an error that is a string': [(s) => s.emit('error', 'boom'), 'ECONNRESET'],
        'an error that is undefined': [(s) => s.emit('error', undefined), 'ECONNRESET'],
        'destroy without an error': [(s) => s.destroy(), 200],
    }
    for (let [name, make] of Object.entries(MAKES)) {
        for (let [what, [act, status]] of Object.entries(ACTS)) {
            for (let wait of [true, false]) {
                it(`${name}, ${what} ${wait ? 'before' : 'after'} hapi takes it: ${status}, and the next request is served`, async function() {
                    let r = await run(make, act, wait)
                    assert.deepEqual([r.status, r.held, r.src.destroyed], [status, true, true])
                })
            }
        }
    }

    it('a file that is not there: the connection is ended', async function() {
        let r = await run(() => fs.createReadStream(missing), () => {}, true)
        assert.deepEqual([r.status, r.held], ['ECONNRESET', true])
    })

    it('a stream without an error is sent as it is', async function() {
        let r = await run(() => Readable.from([Buffer.from('abc'), Buffer.from('def')], { objectMode: false }), () => {}, true)
        assert.deepEqual([r.status, r.body], [200, 'abcdef'])
    })

    it('a listener of the handler gets the error again after hapi takes the stream', async function() {
        let seen = []
        let err = boom()
        let make = () => new PassThrough().on('error', (v) => seen.push(v))
        let r = await run(make, (s) => s.destroy(err), true)
        assert.equal(r.status, 'ECONNRESET')
        assert.ok(seen.length === 2 && seen.every((v) => v === err), `${seen.length} times`)
    })

    it('two errors before hapi takes the stream: the first one is the one which is given again', async function() {
        let seen = []
        let errs = [boom(), new Error('boom 2')]
        let make = () => new PassThrough().on('error', (v) => seen.push(errs.indexOf(v)))
        let r = await run(make, (s) => errs.forEach((err) => s.emit('error', err)), true)
        assert.equal(r.status, 'ECONNRESET')
        assert.deepEqual(seen, [0, 1, 0])
    })

    //關卡之路由不重發(README〈holdStream〉: 由gate.route註冊者已由關卡處置), 使用端於pre取得而自行讀取之串流只收到一次
    it('a route of a gate does not give the error again', async function() {
        let seen = []
        let method = () => new PassThrough().on('error', (v) => seen.push(v))
        let handler = async (req) => {
            req.pre.s.emit('error', boom())
            req.pre.s.pipe(new PassThrough())
            await sleep(20)
            return 'done'
        }
        let r = await kit.one(handler, { options: { pre: [{ method, assign: 's' }] } })
        assert.deepEqual([r.status, r.body, seen.length], [200, 'done', 1])
    })

    it('an error with a listener of the handler: the stream is not destroyed by this function', async function() {
        let s = new PassThrough()
        s.on('error', () => {})
        holdStream(s)
        s.emit('error', boom())
        await sleep(10)
        assert.equal(s.destroyed, false)
        s.destroy()
    })

    it('calling it twice changes nothing more', async function() {
        let s = new PassThrough()
        holdStream(s)
        let { pipe, emit } = s
        assert.equal(holdStream(s), true)
        assert.ok(s.pipe === pipe && s.emit === emit)
        assert.equal(s.listeners('error').length, 1)
        s.destroy()
    })

    it('pipe gives what the stream gives, also with options', function() {
        let s = new PassThrough()
        let to = new PassThrough()
        let args = null
        s.pipe = function (...v) {
            args = v
            return this === s ? 'result' : 'other'
        }
        holdStream(s)
        let opt = { end: false }
        assert.equal(s.pipe(to, opt), 'result')
        assert.ok(args.length === 2 && args[0] === to && args[1] === opt)
    })

    it('other values are not changed and give false', function() {
        let revoked = Proxy.revocable({}, {})
        revoked.revoke()
        let throwing = (key) => Object.defineProperty({}, key, {
            get() {
                throw new Error('x')
            },
        })
        let values = {
            'nothing': undefined,
            'null': null,
            'text': 'abc',
            'number': 5,
            'buffer': Buffer.from('a'),
            'object': { a: 1 },
            'pipe that is not a function': { pipe: 1 },
            'pipe without the members of a stream': { pipe: () => {} },
            'pipe that can not be read': throwing('pipe'),
            'source that can not be read': throwing('source'),
            'a revoked proxy': revoked.proxy,
            'a frozen stream': Object.freeze(new PassThrough()),
        }
        for (let [name, v] of Object.entries(values)) {
            assert.equal(holdStream(v), false, name)
        }
    })
})
