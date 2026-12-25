import assert from 'assert/strict'
import { spawn } from 'child_process'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { AUTH, F401, F500, TOKEN, brief, call, useKit } from './tools/gateKit.mjs'


//發布之產物: 以現行src、toolg於副本建置(repo之dist只於發布時重建, 不以其為準), require與import皆可載入且行為相同


let fdRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let fdCopy = path.join(fdRepo, 'test', '_tmp', 'unit-dist')


//build, 於副本執行toolg/gDistRollup.mjs, 回傳{ code, out }
let build = () => new Promise((resolve, reject) => {
    let out = ''
    let child = spawn(process.execPath, [path.join('toolg', 'gDistRollup.mjs')], { cwd: fdCopy, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (c) => {
        out += c
    })
    child.stderr.on('data', (c) => {
        out += c
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out }))
})


describe('unit-dist', function() {
    let kit = useKit()
    let fpMain = ''

    before(async function() {
        this.timeout(300000)
        fs.rmSync(fdCopy, { recursive: true, force: true })
        for (let name of ['src', 'toolg', 'package.json']) {
            fs.cpSync(path.join(fdRepo, name), path.join(fdCopy, name), { recursive: true })
        }
        let r = await build()
        assert.equal(r.code, 0, r.out)
        let { main } = JSON.parse(fs.readFileSync(path.join(fdCopy, 'package.json'), 'utf8'))
        fpMain = path.join(fdCopy, main)
    })

    after(function() {
        fs.rmSync(fdCopy, { recursive: true, force: true })
    })

    it('there is one bundle, at main of package.json', function() {
        assert.deepEqual(fs.readdirSync(path.join(fdCopy, 'dist')).sort(), ['w-serv-gate.umd.js', 'w-serv-gate.umd.js.map'])
        assert.equal(path.basename(fpMain), 'w-serv-gate.umd.js')
    })

    it('only the built-in modules used by src are left outside', function() {
        let names = [...fs.readFileSync(fpMain, 'utf8').matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1])
        assert.deepEqual([...new Set(names)].sort(), ['async_hooks', 'crypto', 'http'])
    })

    it('require and import both give the function, which guards a server', async function() {
        let viaRequire = createRequire(import.meta.url)(fpMain)
        let viaImport = (await import(pathToFileURL(fpMain).href)).default
        for (let create of [viaRequire, viaImport]) {
            assert.throws(() => create({}), { message: 'createServGate: invalid opt.token: must be given unless opt.verify is given or opt.usePublic is true' })
            let server = kit.newServer()
            let gate = create({ token: TOKEN })
            gate.attach(server)
            gate.route([
                { method: 'GET', path: '/a', gate: 'login', handler: () => ({ a: 1 }) },
                {
                    method: 'GET',
                    path: '/b',
                    gate: 'public',
                    handler: () => {
                        throw new Error('x')
                    },
                },
            ])
            await server.start()
            let get = async (url, headers) => brief(await call(server.info.port, 'GET', url, { headers }))
            assert.deepEqual([await get('/a'), await get('/a', AUTH), await get('/b')], [F401, '200 {"a":1}', F500])
        }
    })

})
