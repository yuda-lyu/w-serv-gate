import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { JSON_TYPE, brief, call, sleep, until, useKit } from './tools/gateKit.mjs'


//規格第8節與10.2: README之範例逐字可執行. 範例只有README一份, 本檔取出後只換匯入路徑與埠號, 於檔末加上匯出


let fdTest = path.dirname(fileURLToPath(import.meta.url))
let fdTmp = path.join(fdTest, '_tmp', 'api-readme')
let md = fs.readFileSync(path.join(fdTest, '..', 'README.md'), 'utf8').replaceAll('\r\n', '\n')
let urlEntry = pathToFileURL(path.join(fdTest, '..', 'src', 'createServGate.mjs')).href
let KEYS = ['MY_TOKEN', 'ANN_TOKEN', 'BOB_TOKEN', 'MY_DIR']


//blocks, README內以//example: 名稱起首之js區塊
let blocks = new Map([...md.matchAll(/```js\n(\/\/example: (\w+)\n[\s\S]*?)```/g)].map((m) => [m[2], m[1]]))


//load, 取出範例寫為模組後匯入; 每次用新檔名, 避免取到模組快取
let count = 0
let load = async (name, tail = '') => {
    let code = blocks.get(name).replace('from \'w-serv-gate\'', `from '${urlEntry}'`).replace('port: 8080', 'port: 0')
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

    let loadCheckRoutes = async () => (await load('d6', '\nimport assert from \'assert\'\nimport http from \'http\'\nexport { checkRoutes }\n')).checkRoutes

    it('has exactly these examples, and every import is replaced', function() {
        assert.deepEqual([...blocks.keys()], ['ex1', 'ex2', 'ex3', 'ex4', 'd6'])
        for (let name of ['ex1', 'ex2', 'ex3', 'ex4']) {
            assert.equal(blocks.get(name).split('from \'w-serv-gate\'').length, 2)
            assert.equal(blocks.get(name).split('port: 8080').length, 2)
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
            assert.deepEqual(kit.safes(), [{ kind: 'storeBusy', reason: 'genFail', status: 503, route: 'DELETE /items/{id}', errType: 'Error' }])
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

})
