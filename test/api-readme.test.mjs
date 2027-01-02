import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import Boom from '@hapi/boom'
import { AUTH, BIN_TYPE, F401, F404, F500, JSON_TYPE, TOKEN, brief, call, fail, rawCall, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第8節與10.2: README之範例逐字可執行, 各表所寫之例外情形與實際狀態碼相符. 範例只有README一份, 本檔取出後只換匯入路徑與埠號, 於檔末加上匯出


let fdTest = path.dirname(fileURLToPath(import.meta.url))
let fdTmp = path.join(fdTest, '_tmp', 'api-readme')
let md = fs.readFileSync(path.join(fdTest, '..', 'README.md'), 'utf8').replaceAll('\r\n', '\n')
let urlEntry = pathToFileURL(path.join(fdTest, '..', 'src', 'createServGate.mjs')).href
let KEYS = ['MY_TOKEN', 'ANN_TOKEN', 'BOB_TOKEN', 'SYNC_TOKEN', 'MY_DIR']


//blocks, README內以//example: 名稱起首之js區塊
let blocks = new Map([...md.matchAll(/```js\n(\/\/example: (\w+)\n[\s\S]*?)```/g)].map((m) => [m[2], m[1]]))


//load, 取出範例寫為模組後匯入; 每次用新檔名, 避免取到模組快取
let count = 0
let load = async (name, tail = '') => {
    let code = blocks.get(name).replace('from \'w-serv-gate\'', `from '${urlEntry}'`).replaceAll('from \'w-serv-gate/src/', `from '${new URL('.', urlEntry).href}`).replace('port: 8080', 'port: 0')
    let fp = path.join(fdTmp, `${name}-${count++}.mjs`)
    fs.writeFileSync(fp, code + tail)
    return import(pathToFileURL(fp).href)
}


let bearer = (token) => token === undefined ? {} : { authorization: `Bearer ${token}` }


describe('api-readme', function() {
    let kit = useKit()
    let envs = {}

    before(function() {
        fs.mkdirSync(fdTmp, { recursive: true })
    })

    after(function() {
        fs.rmSync(fdTmp, { recursive: true, force: true })
    })

    beforeEach(function() {
        for (let k of KEYS) {
            envs[k] = process.env[k]
            delete process.env[k]
        }
    })

    afterEach(function() {
        for (let k of KEYS) {
            delete process.env[k]
            if (envs[k] !== undefined) {
                process.env[k] = envs[k]
            }
        }
    })

    //run, 載入範例並登記其伺服器於案末關閉
    let run = async (name, names) => {
        let m = await load(name, `\nexport { ${names} }\n`)
        kit.servers.push(m.server)
        return { ...m, call: async (method, url, token, opt = {}) => brief(await call(m.server.info.port, method, url, { ...opt, headers: { ...bearer(token), ...opt.headers } })) }
    }

    //says, 該句須恰出現一次; 改寫該句者, 須一併核對同一案所實跑之狀態碼
    let says = (text) => assert.equal(md.split(text).length, 2, text)

    let loadCheckRoutes = async () => (await load('d6', '\nimport assert from \'assert\'\nimport http from \'http\'\nexport { checkRoutes }\n')).checkRoutes

    it('has exactly these examples, and every import is replaced', function() {
        assert.deepEqual([...blocks.keys()], ['ex1', 'ex2', 'ex3', 'ex5', 'ex6', 'ex4', 'd6'])
        for (let name of ['ex1', 'ex2', 'ex3', 'ex4', 'ex5', 'ex6']) {
            let code = blocks.get(name)
            assert.deepEqual([code.split('from \'w-serv-gate\'').length, code.split('from \'w-serv-gate/src/').length], name === 'ex6' ? [1, 3] : [2, 1])
            assert.equal(code.split('port: 8080').length, 2)
        }
    })

    describe('ex1: one token', function() {

        it('without MY_TOKEN it is refused before the server starts', async function() {
            await assert.rejects(load('ex1'), { message: 'createServGate: invalid opt.token: must be given unless opt.verify is given or opt.usePublic is true' })
            process.env.MY_TOKEN = ''
            await assert.rejects(load('ex1'), /^Error: createServGate: invalid opt\.token: /)
        })

        it('replies what README says', async function() {
            process.env.MY_TOKEN = 'abc'
            let m = await run('ex1', 'server, gate')
            let post = (token, body, headers) => m.call('POST', '/api/sum', token, { headers: { ...JSON_TYPE, ...headers }, body })
            assert.equal(await m.call('GET', '/health'), '200 {"status":"ok"}')
            assert.equal(await post('abc', '{"nums":[1,2]}'), '200 {"sum":3}')
            assert.equal(await post(undefined, '{"nums":[1,2]}'), '401 {"err":"unauthorized","code":"unauthorized"}')
            assert.equal(await post('abd', '{"nums":[1,2]}'), '401 {"err":"unauthorized","code":"unauthorized"}')
            assert.equal(await post('abc', '{"nums":["a"]}'), '400 {"err":"bad request","code":"badRequest"}')
            assert.equal(await post('abc', '{"nums":[1]}', { origin: 'https://app.example.com' }), '200 {"sum":1}')
            assert.equal(await post('abc', '{"nums":[1]}', { origin: 'https://other.example.com' }), '403 {"err":"forbidden origin","code":"badOrigin"}')
        })

        it('d6 passes with the right table and fails with a wrong one', async function() {
            process.env.MY_TOKEN = 'abc'
            let checkRoutes = await loadCheckRoutes()
            let { gate, server } = await run('ex1', 'server, gate')
            let uri = server.info.uri
            let expected = { 'GET /health': 'public', 'POST /api/sum': 'login' }
            await checkRoutes({ gate, uri, expected })
            let { 'POST /api/sum': one, ...less } = expected
            let bads = {
                'a route is not listed': less,
                'a listed route does not exist': { ...expected, 'GET /x': one },
                'a declaration is changed': { ...expected, 'POST /api/sum': 'public' },
            }
            for (let [name, bad] of Object.entries(bads)) {
                await assert.rejects(checkRoutes({ gate, uri, expected: bad }), { code: 'ERR_ASSERTION' }, name)
            }
        })

        it('d6 also calls routes with parameters of more segments, of every method, and with vhost', async function() {
            let checkRoutes = await loadCheckRoutes()
            let seen = []
            let row = (method, path, vhost) => ({ method, path, vhost, gate: 'login', handler: () => 'x' })
            let m = await kit.start({
                before: (server) => server.events.on('response', (q) => seen.push([q.route.path, q.path])),
                defs: [row('GET', '/a/{p*2}'), row('GET', '/b/{p*}'), row('GET', '/c/{p?}'), row('GET', '/d/{p}.{q}'), row('*', '/e'), row('POST', '/f', ['w.test', 'v.test'])],
            })
            let expected = { 'GET /a/{p*2}': 'login', 'GET /b/{p*}': 'login', 'GET /c/{p?}': 'login', 'GET /d/{p}.{q}': 'login', '* /e': 'login', 'POST /f v.test,w.test': 'login' }
            await checkRoutes({ gate: m.gate, uri: m.server.info.uri, expected })
            assert.deepEqual(seen.sort(), [['/a/{p*2}', '/a/x/x'], ['/b/{p*}', '/b/x'], ['/c/{p?}', '/c/x'], ['/d/{p}.{q}', '/d/x.x'], ['/e', '/e'], ['/f', '/f']])
        })

        it('d6 with allowedHosts needs the host of uri and every vhost in the list, else it gets badHost', async function() {
            let checkRoutes = await loadCheckRoutes()
            let defs = [{ method: 'GET', path: '/a', gate: 'login', handler: () => 'x' }, { method: 'GET', path: '/b', vhost: 'v.test', gate: 'login', handler: () => 'x' }]
            let expected = { 'GET /a': 'login', 'GET /b v.test': 'login' }
            for (let [allowedHosts, isGood] of [[['127.0.0.1', 'v.test'], true], [['v.test'], false], [['127.0.0.1'], false]]) {
                let m = await kit.start({ opt: { allowedHosts }, defs })
                let r = checkRoutes({ gate: m.gate, uri: m.server.info.uri, expected })
                await (isGood ? r : assert.rejects(r, { code: 'ERR_ASSERTION', actual: 403, expected: 401 }))
            }
        })

        it('d6 fails when a route that is not public can be called without a token', async function() {
            let checkRoutes = await loadCheckRoutes()
            let m = await kit.start({ opt: { verify: () => true }, defs: { method: 'GET', path: '/a', gate: 'login', handler: () => 'open' } })
            await assert.rejects(checkRoutes({ gate: m.gate, uri: m.server.info.uri, expected: { 'GET /a': 'login' } }), { code: 'ERR_ASSERTION', actual: 200, expected: 401 })
        })

    })

    describe('ex4: an own message for input that is refused', function() {

        it('genFail in validate.failAction is sent, and genFail in the check itself is not', async function() {
            process.env.MY_TOKEN = 'abc'
            let m = await run('ex4', 'server, gate')
            let post = (url, body) => m.call('POST', url, 'abc', { headers: JSON_TYPE, body })
            assert.equal(await post('/notes', '{"text":"a"}'), '200 {"text":"a"}')
            assert.equal(await post('/notes', '{"text":1}'), '422 {"err":"text is required","code":"textMissing"}')
            let payload = () => {
                throw m.gate.genFail('textMissing', 422, 'text is required')
            }
            m.gate.route({ method: 'POST', path: '/no', gate: 'login', options: { validate: { payload } }, handler: () => 'x' })
            assert.equal(await post('/no', '{"text":1}'), '400 {"err":"bad request","code":"badRequest"}')
        })

    })

    describe('ex5: a route with a check of its own', function() {

        beforeEach(function() {
            process.env.MY_TOKEN = 'abc'
            process.env.SYNC_TOKEN = 's1'
        })

        it('replies what README says', async function() {
            let m = await run('ex5', 'server, gate')
            let refused = '200 {"state":"error","msg":"invalid token"}'
            let post = (url, token) => m.call('POST', url, token, { headers: JSON_TYPE, body: '"b"' })
            assert.equal(await post('/sync?token=s1'), '200 {"state":"success","msg":"b"}')
            assert.deepEqual([await post('/sync'), await post('/sync?token='), await post('/sync?token=s2', 'abc'), await post('/sync?token=s1&token=s1')], Array(4).fill(refused))
            assert.deepEqual([await m.call('GET', '/me', 'abc'), await m.call('GET', '/me?token=s1')], ['200 {"id":"me"}', '401 {"err":"unauthorized","code":"unauthorized"}'])
            delete process.env.SYNC_TOKEN
            assert.deepEqual([await post('/sync'), await post('/sync?token='), await post('/sync?token=undefined')], Array(3).fill(refused))
        })

        it('what the table of { reply } says is what is accepted', async function() {
            says('| `status` | 200,或 400 至 599 之整數 | `401` |')
            says('| `headers` | 物件,只收 `retry-after` 與 `allow`,值為 1 至 128 個可見 ASCII 字元或空格 | `{}` |')
            let ask = async (reply) => {
                let r = await kit.one(() => 'x', { opt: { funLog: () => {} }, gate: { check: () => ({ reply }) } })
                return [r.status, r.body, r.headers.allow]
            }
            let no = [401, '{"err":"unauthorized","code":"unauthorized"}', undefined]
            assert.deepEqual(await ask({ body: { a: 1 } }), [401, '{"a":1}', undefined])
            for (let [status, isGood] of [[199, false], [200, true], [201, false], [399, false], [400, true], [599, true], [600, false]]) {
                assert.deepEqual(await ask({ status, body: {} }), isGood ? [status, '{}', undefined] : no, String(status))
            }
            for (let [allow, isGood] of [['', false], ['G', true], ['G '.repeat(63) + 'GE', true], ['G'.repeat(129), false], ['\u4e2d', false]]) {
                assert.deepEqual(await ask({ body: {}, headers: { allow } }), isGood ? [401, '{}', allow] : no, allow)
            }
        })

        it('d6: a route whose check replies another status than 401 makes it fail, the others pass', async function() {
            let checkRoutes = await loadCheckRoutes()
            for (let [value, isGood] of [[false, true], [{ reply: { status: 200, body: {} } }, false]]) {
                let check = () => value
                let m = await kit.start({ defs: { method: 'POST', path: '/a', gate: { check }, handler: () => 'x' } })
                let r = checkRoutes({ gate: m.gate, uri: m.server.info.uri, expected: { 'POST /a': { check } } })
                await (isGood ? r : assert.rejects(r, { code: 'ERR_ASSERTION', actual: 200, expected: 401 }))
            }
        })

    })

    describe('ex6: a server without a gate', function() {

        it('replies what README says', async function() {
            process.env.MY_DIR = path.join(fdTmp, 'ex6')
            fs.mkdirSync(process.env.MY_DIR, { recursive: true })
            let m = await run('ex6', 'server')
            let port = m.server.info.port
            assert.equal((await call(port, 'GET', '/file')).status, 'ECONNRESET')
            let r = await rawCall(port, ['POST /none HTTP/1.1', 'Host: h.test', 'Connection: keep-alive', 'Content-Length: 52428800'], 'abc')
            assert.deepEqual([r.status, r.headers.connection], [404, 'close'])
            fs.writeFileSync(path.join(process.env.MY_DIR, 'data.bin'), 'abc')
            assert.equal(await m.call('GET', '/file'), '200 abc')
        })

    })

    describe('ex2: users, rights, own shape and access records', function() {

        beforeEach(function() {
            process.env.ANN_TOKEN = 'token-ann'
            process.env.BOB_TOKEN = 'token-bob'
        })

        it('replies what README says and records every request', async function() {
            let m = await run('ex2', 'server, gate, records')
            let own = { origin: `http://127.0.0.1:${m.server.info.port}` }
            let rows = [
                [['GET', '/me', 'token-ann'], '200 {"id":"ann"}', '', 200],
                [['GET', '/me'], '401 {"ok":false,"error":"unauthorized","code":"unauthorized"}', 'unauthorized', 401],
                [['GET', '/items/9', 'token-bob'], '404 {"ok":false,"error":"the item is not found","code":"itemNotFound"}', 'itemNotFound', 404],
                [['GET', '/items/1', 'token-bob'], '200 {"id":"1","name":"first"}', '', 200],
                [['DELETE', '/items/1', 'token-bob'], '403 {"ok":false,"error":"forbidden","code":"forbidden"}', 'forbidden', 403],
                [['DELETE', '/items/locked', 'token-ann'], '503 {"retry":"after_1s","ok":false,"error":"the store is busy","code":"storeBusy"}', 'storeBusy', 503],
                [['DELETE', '/items/1', 'token-ann', { headers: own }], '200 {"ok":true}', '', 200],
                [['DELETE', '/items/1', 'token-ann', { headers: { origin: 'http://other.test' } }], '403 {"ok":false,"error":"forbidden origin","code":"badOrigin"}', 'badOrigin', 403],
            ]
            for (let [args, reply] of rows) {
                assert.equal(await m.call(...args), reply)
            }
            await until(() => m.records.length === rows.length, 'all records')
            assert.deepEqual(m.records, rows.map(([[method, url], , kind, status]) => {
                if (kind === 'badOrigin') { //路由比對前即被拒, hapi以未知路徑之路由表示
                    return { route: 'delete /{p*}', declared: null, kind, status }
                }
                let p = url === '/me' ? url : '/items/{id}'
                return { route: `${method.toLowerCase()} ${p}`, declared: method === 'DELETE' ? { can: 'item.remove' } : 'login', kind, status }
            }))
            //主控台只有一行摘要, 沒有檔案路徑
            assert.deepEqual(kit.safes(), [{ kind: 'storeBusy', reason: 'genFail', reasonCode: 'genFail', status: 503, route: 'DELETE /items/{id}', errType: 'Error' }])
            assert.equal(kit.texts().join().includes('items.db'), false)
        })

        it('d6 passes with its routes', async function() {
            let checkRoutes = await loadCheckRoutes()
            let { gate, server } = await run('ex2', 'server, gate')
            await checkRoutes({ gate, uri: server.info.uri, expected: { 'GET /me': 'login', 'GET /items/{id}': 'login', 'DELETE /items/{id}': { can: 'item.remove' } } })
        })

        it('a request without a token is refused even when a token variable is empty', async function() {
            process.env.BOB_TOKEN = ''
            let m = await run('ex2', 'server')
            assert.equal(await m.call('GET', '/me'), '401 {"ok":false,"error":"unauthorized","code":"unauthorized"}')
        })

    })

    describe('ex3: a package on the server of its user', function() {

        beforeEach(function() {
            process.env.MY_TOKEN = 'abc'
            process.env.MY_DIR = path.join(fdTmp, 'files')
            fs.mkdirSync(process.env.MY_DIR, { recursive: true })
        })

        it('replies what README says, and the own route of the user is not changed', async function() {
            let m = await run('ex3', 'server, files')
            assert.equal(await m.call('PUT', '/files/a.txt', 'abc', { body: 'hello' }), '200 {"ok":true}')
            assert.equal(await m.call('GET', '/files/a.txt', 'abc'), '200 hello')
            assert.equal(await m.call('GET', '/files/a.txt'), '401 {"err":"unauthorized","code":"unauthorized"}')
            assert.equal(await m.call('PUT', '/files/c.txt', 'no', { body: 'x' }), '401 {"err":"unauthorized","code":"unauthorized"}')
            assert.equal(fs.existsSync(path.join(process.env.MY_DIR, 'c.txt')), false)
            assert.equal(await m.call('GET', '/files/b.txt', 'abc'), '404 {"err":"the file is not found","code":"fileNotFound"}')
            assert.equal(await m.call('GET', '/files/..%5Cb.txt', 'abc'), '400 {"err":"invalid file name","code":"badName"}')
            assert.equal(await m.call('GET', '/own'), '200 own route')
            assert.deepEqual(m.files.table().map((r) => [r.method, r.path, r.gate]).sort(), [['GET', '/files/{name}', 'login'], ['GET', '/own', null], ['PUT', '/files/{name}', 'login']])
        })

        it('d6 passes with its routes, and does not call the own route of the user', async function() {
            let checkRoutes = await loadCheckRoutes()
            let { files, server } = await run('ex3', 'server, files')
            let seen = []
            server.events.on('response', (q) => seen.push(q.path))
            await checkRoutes({ gate: files, uri: server.info.uri, expected: { 'GET /own': null, 'PUT /files/{name}': 'login', 'GET /files/{name}': 'login' } })
            assert.deepEqual(seen, ['/files/x', '/files/x'])
        })

        it('at attach it says that only its own routes are guarded', async function() {
            await run('ex3', 'server')
            await sleep(0)
            assert.equal(kit.logs.length, 1)
            assert.match(kit.texts()[0], /\[my-files\]/)
        })

    })

    describe('what the tables say about the special cases is what the service replies', function() {
        let F400 = fail(400, 'bad request', 'badRequest')
        let F415 = fail(415, 'unsupported media type', 'badMediaType')
        let ok = () => 'reached'
        let toss = (make) => (...args) => {
            throw make(...args)
        }
        let quiet = { funLog: () => {} }

        it('HEAD is not declared, and a GET route serves it', async function() {
            says('- `HEAD` 不另外宣告(宣告者由 hapi 拒絕):`GET` 與 `*` 之路由即處理同一路徑之 `HEAD`,檢查相同.')
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            assert.throws(() => m.gate.route({ method: 'HEAD', path: '/b', gate: 'login', handler: ok }), /Cannot set HEAD route/)
            assert.deepEqual([(await m.call('HEAD', '/a')).status, (await m.call('HEAD', '/a', { headers: AUTH })).status], [401, 200])
        })

        it('a request target that is a url with only a host', async function() {
            says('| 請求目標不含路徑(如 `x://主機`;`http`、`https` 等網址只有主機名稱者,路徑為 `/`,不屬此列) |')
            for (let attach of [undefined, { external: true }]) {
                let m = await kit.start({ attach, opt: quiet, defs: { method: 'GET', path: '/', gate: 'login', handler: ok } })
                let ask = async (target, ...more) => brief(await rawCall(m.port, [`GET ${target} HTTP/1.1`, 'Host: h.test', ...more]))
                assert.equal(await ask('x://h.test'), F400)
                for (let target of ['http://h.test', 'https://h.test']) {
                    assert.deepEqual([await ask(target), await ask(target, `Authorization: Bearer ${TOKEN}`)], [F401, '200 reached'], target)
                }
            }
            let m = await kit.start({ defs: { method: 'GET', path: '/a', gate: 'login', handler: ok } })
            assert.equal(brief(await rawCall(m.port, ['GET http://h.test HTTP/1.1', 'Host: h.test'])), F404)
        })

        it('errors thrown by a function of options.validate', async function() {
            says('`genFail` 寫在 `options.validate` 之函數內者無效,回 400 `badRequest`:驗證函數所拋之例外都視為輸入不合,只有 Boom 依其狀態碼回覆(見〈失敗表〉).')
            let gate = null
            let before = (server, g) => {
                gate = g
            }
            for (let [make, reply] of [
                [() => new Error('x'), F400],
                [() => gate.genFail('a', 422, 'b'), F400],
                [() => Boom.forbidden('x'), fail(403, 'forbidden', 'forbidden')],
                [() => Boom.conflict('x'), fail(409, 'conflict', 'clientError')],
                [() => Boom.serverUnavailable('x'), fail(503, 'service unavailable', 'unavailable')],
                [() => Boom.badGateway('x'), F500],
            ]) {
                assert.equal(brief(await kit.one(ok, { before, opt: quiet, options: { validate: { query: toss(make) } } })), reply)
            }
        })

        it('a path that can not be decoded, a content type that is not legal, and content after the body', async function() {
            says('| 本體或 `content-type` 之格式不合、cookie 不合、`validate` 不通過;帶參數之路由之路徑無法解碼(含預檢;沒有比對到這種路由者為 404 `notFound`);請求目標不含路徑;以 400 回覆之[本體之後還有不合語法之內容](見〈界限〉第 1 點) |')
            says('請求帶 `connection: close` 而尚未回覆者,以此 400 作為該請求之回覆')
            let m = await kit.start({ defs: [{ method: 'GET', path: '/p/{x}', gate: 'login', handler: ok }, { method: 'POST', path: '/a', gate: 'login', handler: ok }] })
            assert.equal(brief(await m.call('GET', '/p/%zz', { headers: AUTH })), F400)
            assert.equal(brief(await m.call('GET', '/%zz', { headers: AUTH })), F404)
            assert.equal(brief(await m.call('POST', '/a', { headers: { ...AUTH, 'content-type': 'nope' }, body: '{}' })), F400)
            let ask = (connection) => rawCall(m.port, ['POST /a HTTP/1.1', 'Host: h.test', `Authorization: Bearer ${TOKEN}`, 'Content-Type: application/json', 'Content-Length: 2', `Connection: ${connection}`], '{}x')
            assert.equal(brief(await ask('close')), F400)
            assert.equal((await ask('keep-alive')).status, 200)
        })

        it('content-encoding on a stream route', async function() {
            says('| 內容型別不允許;串流路由帶 `content-encoding`(`payload.parse` 為 `false` 者除外) |')
            for (let [parse, reply] of [[true, F415], ['gunzip', F415], [false, '200 reached']]) {
                let r = await kit.one(ok, { method: 'POST', options: { payload: { output: 'stream', parse } }, req: { headers: { ...AUTH, ...BIN_TYPE, 'content-encoding': 'gzip' }, body: 'x' } })
                assert.equal(brief(r), reply, String(parse))
            }
        })

        it('values returned by the functions of a route', async function() {
            says('| 路由函數(處理函數、`pre`、`ext`、`failAction`)拋錯、reject,或回傳 `Error`、`undefined`、Symbol(可回傳者見下) |')
            says('- 路由函數可回傳 `h.continue`:處理函數為 204;`pre`、`ext`、`validate.failAction`、`response.failAction` 為繼續往下執行;`pre` 之 `failAction` 不可,仍為 500.`pre` 之 `failAction` 回傳 `undefined` 者為繼續往下執行.')
            let go = (q, h) => h.continue
            let no = () => undefined
            let bad = toss(() => new Error('x'))
            let places = [
                ['pre', (f) => ({ pre: [f] }), '200 reached', F500],
                ['onPreHandler', (f) => ({ ext: { onPreHandler: { method: f } } }), '200 reached', F500],
                ['validate.failAction', (f) => ({ validate: { query: bad, failAction: f } }), '200 reached', F500],
                ['response.failAction', (f) => ({ response: { schema: bad, failAction: f } }), '200 reached', F500],
                ['the failAction of pre', (f) => ({ pre: [{ method: bad, failAction: f }] }), F500, '200 reached'],
            ]
            for (let [place, make, ...replies] of places) {
                let got = []
                for (let f of [go, no]) {
                    got.push(brief(await kit.one(ok, { opt: quiet, options: make(f) })))
                }
                assert.deepEqual(got, replies, place)
                assert.equal(brief(await kit.one(ok, { opt: quiet, options: make(() => new Error('x')) })), F500, place)
            }
            assert.deepEqual([brief(await kit.one(go)), brief(await kit.one(no, { opt: quiet }))], ['204', F500])
        })

        it('the text of a Boom of 4xx', async function() {
            says('| 路由函數或驗證函數拋出其他 4xx 之 Boom | 同狀態碼之上列 `kind`,沒有者為 `clientError` | 原狀態碼 | 同狀態碼之上列 `msg`,沒有者為該狀態碼之標準文字小寫(沒有標準文字者為 `bad request`) |')
            for (let [statusCode, reply] of [
                [411, fail(411, 'content-length is required', 'lengthRequired')],
                [422, fail(422, 'unprocessable entity', 'clientError')],
                [499, fail(499, 'bad request', 'clientError')],
            ]) {
                let f = toss(() => new Boom.Boom('x', { statusCode }))
                assert.deepEqual([brief(await kit.one(f)), brief(await kit.one(ok, { options: { pre: [f] } }))], [reply, reply])
            }
        })

        it('settings that ignore a failure let the handler run', async function() {
            says('- `pre` 之 `failAction` 為 `\'ignore\'` 或 `\'log\'` 者,依 hapi 之定義:該 `pre` 失敗時照常往下執行處理函數,沒有失敗回覆,也不記錄.')
            says('- 路由或伺服器把 `state.failAction` 設為 `\'ignore\'`、`\'log\'`,或把 `state.parse` 設為 `false` 者,cookie 不合時不回 400,照常往下執行.')
            let seen = []
            let opt = { funLog: (label, safe) => seen.push(safe.kind) }
            let req = { headers: { ...AUTH, cookie: 'a="' } }
            for (let failAction of ['ignore', 'log']) {
                let r = await kit.one(ok, { opt, options: { pre: [{ method: toss(() => new Error('x')), failAction }] } })
                assert.deepEqual([brief(r), r.n], ['200 reached', 1], failAction)
            }
            for (let state of [{ failAction: 'ignore' }, { failAction: 'log' }, { parse: false }]) {
                for (let place of [{ options: { state } }, { serverOpt: { routes: { state } } }]) {
                    let r = await kit.one(ok, { opt, req, ...place })
                    assert.deepEqual([brief(r), r.n], ['200 reached', 1], JSON.stringify(place))
                }
            }
            assert.deepEqual(seen, [])
            assert.deepEqual([brief(await kit.one(ok, { opt, req })), seen], [F400, ['badRequest']]) //沒有上列設定者
        })

        it('a range request, and the setting that turns it off', async function() {
            says('不需要範圍請求者,於路由之 `options` 或伺服器之 `routes` 設 `response: { ranges: false }`:一律回覆完整內容,不再有 206 與 416.')
            let seen = []
            let opt = { funLog: (label, safe) => seen.push(safe.kind) }
            let response = { ranges: false }
            for (let [place, statuses] of [[{}, [206, 416]], [{ options: { response } }, [200, 200]], [{ serverOpt: { routes: { response } } }, [200, 200]]]) {
                let got = []
                for (let range of ['bytes=1-2', 'bytes=90-']) {
                    let r = await kit.one(ok, { opt, req: { headers: { ...AUTH, range } }, ...place })
                    got.push(r.status)
                }
                assert.deepEqual([got, seen], [statuses, []], JSON.stringify(place))
            }
        })

        it('the codes of the records are those of the table, and the two of attach are in the text', async function() {
            let { default: reasons } = await import('../src/_reasons.mjs')
            let rows = md.split('\n| `reasonCode` | 意義 |\n|---|---|\n')[1].split('\n\n')[0].split('\n')
            let codes = rows.flatMap((row) => row.split('|')[1].match(/\w+/g))
            assert.deepEqual([...codes].sort(), Object.keys(reasons).sort())
            says('`reasonCode` 依序為 `noVerification`、`externalOnly`')
        })

    })

})
