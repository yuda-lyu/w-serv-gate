import assert from 'assert/strict'
import http from 'http'
import wpw from 'w-playwright'
import { TOKEN, until, useKit } from './tools/gateKit.mjs'


//規格第5.1、6.2節與10.1第8項: 真瀏覽器實際送出之Origin(同源POST、跨來源POST、預檢)經關卡之結果
//本套件沒有畫面, 測試頁只有一顆按鈕與一個結果區, 故不設標準圖; 按鈕以真滑鼠點擊, 請求由瀏覽器自行加上Origin


//ARGS, 瀏覽器只能連本機: 其他名稱一律解析失敗
let ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1']


//genPage, 測試頁: 按下按鈕即以fetch送出, 結果寫入#out(狀態碼與本體, 或fetch失敗之錯誤名稱)
let genPage = (url, init) => `<!doctype html><meta charset="utf-8"><title>origin</title>
<button id="go">send</button><pre id="out"></pre>
<script>
document.querySelector('#go').addEventListener('click', async () => {
    let text = ''
    try {
        let r = await fetch(${JSON.stringify(url)}, ${JSON.stringify(init)})
        text = r.status + ' ' + (await r.text())
    }
    catch (err) {
        text = err.name
    }
    document.querySelector('#out').textContent = text
})
</script>`


let JSON_POST = { method: 'POST', headers: { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{"a":1}' }


describe('e2e-origin', function() {
    let kit = useKit()
    let browser = null
    let pages = []

    before(async function() {
        this.timeout(wpw.LAUNCH_HOOK_TIMEOUT_MS)
        let b = await wpw.launchChromium({ headless: true, autoInstall: true, args: ARGS })
        await b.close()
    })

    beforeEach(async function() {
        browser = await wpw.launchChromium({ headless: true, args: ARGS })
    })

    afterEach(async function() {
        await browser.close()
        for (let server of pages.splice(0)) {
            await new Promise((resolve) => server.close(resolve))
        }
    })

    //startApi, 含POST /api與自己之網頁/page; seen為伺服器收到之/api請求[方法, Origin], n為處理函數執行次數
    let startApi = async (opt, init = JSON_POST, serverOpt) => {
        let out = { seen: [], n: 0 }
        let m = await kit.start({
            opt,
            serverOpt,
            before: (server) => {
                server.listener.on('request', (req) => {
                    if (req.url === '/api') {
                        out.seen.push([req.method, req.headers.origin])
                    }
                })
            },
            defs: [
                { method: 'GET', path: '/page', gate: 'public', handler: (q, h) => h.response(genPage('/api', init)).type('text/html') },
                { method: ['GET', 'POST'], path: '/api', gate: 'login', handler: () => ({ n: ++out.n }) },
            ],
        })
        return Object.assign(out, { origin: `http://127.0.0.1:${m.port}` })
    }

    //press, 開啟網頁並點按鈕, 回傳結果區之文字
    let press = async (url) => {
        let page = await browser.newPage()
        await page.goto(url)
        await page.getByRole('button', { name: 'send' }).click()
        await page.waitForFunction('document.querySelector("#out").textContent !== ""')
        return page.locator('#out').textContent()
    }

    describe('a page of the server itself', function() {

        it('its POST has Origin and is refused when allowedOrigins is not given', async function() {
            let api = await startApi({})
            assert.equal(await press(`${api.origin}/page`), '403 {"err":"forbidden origin","code":"badOrigin"}')
            assert.deepEqual([api.seen, api.n], [[['POST', api.origin]], 0])
        })

        it('its POST passes with self, without a preflight', async function() {
            let api = await startApi({ allowedOrigins: ['self'], allowedHosts: ['127.0.0.1'] })
            assert.equal(await press(`${api.origin}/page`), '200 {"n":1}')
            assert.deepEqual([api.seen, api.n], [[['POST', api.origin]], 1])
        })

        //規格2.3: 模組與字型以CORS模式載入, 同源亦帶Origin; 一般之script不帶
        for (let [path, tag] of [
            ['/module.js', '<script type="module" src="/module.js"></script>'],
            ['/font.woff2', '<style>@font-face { font-family: f; src: url(/font.woff2) } p { font-family: f }</style><p>text</p>'],
        ]) {
            it(`its GET of ${path} has Origin: refused when allowedOrigins is not given, passes with self`, async function() {
                for (let [opt, status] of [[{}, 403], [{ allowedOrigins: ['self'], allowedHosts: ['127.0.0.1'] }, 200]]) {
                    let seen = {}
                    let file = (path, type, text) => ({ method: 'GET', path, gate: 'public', handler: (q, h) => h.response(text).type(type) })
                    let m = await kit.start({
                        opt,
                        before: (server) => server.events.on('response', (q) => {
                            seen[q.path] = [q.headers.origin, q.response.statusCode]
                        }),
                        defs: [
                            file('/page', 'text/html', `<!doctype html><meta charset="utf-8"><title>page</title>${tag}<script src="/plain.js"></script>`),
                            file('/plain.js', 'text/javascript', ';'),
                            file('/module.js', 'text/javascript', ';'),
                            file('/font.woff2', 'font/woff2', 'x'),
                        ],
                    })
                    let page = await browser.newPage()
                    await page.goto(`http://127.0.0.1:${m.port}/page`)
                    await until(() => path in seen && '/plain.js' in seen, path)
                    assert.deepEqual([seen[path], seen['/plain.js']], [[`http://127.0.0.1:${m.port}`, status], [undefined, 200]])
                }
            })
        }

        it('its GET has no Origin and passes when allowedOrigins is not given', async function() {
            let api = await startApi({}, { headers: JSON_POST.headers })
            assert.equal(await press(`${api.origin}/page`), '200 {"n":1}')
            assert.deepEqual([api.seen, api.n], [[['GET', undefined]], 1])
        })

    })

    describe('a page of another origin', function() {

        //run, 網頁先起(其來源供allowedOrigins使用), 再起服務; 網頁內容於請求時才產生
        let run = async (genOpt, { init = JSON_POST, headers, path = '/api', serverOpt } = {}) => {
            let html = ''
            let server = http.createServer((req, res) => {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'connection': 'close', ...headers })
                res.end(html)
            })
            pages.push(server)
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
            let from = `http://127.0.0.1:${server.address().port}`
            let api = await startApi(genOpt(from), JSON_POST, serverOpt)
            html = genPage(`${api.origin}${path}`, init)
            return { text: await press(from), from, api }
        }

        it('is allowed: the preflight and the POST pass, and the page can read the reply', async function() {
            let { text, from, api } = await run((from) => ({ allowedOrigins: [from] }))
            assert.equal(text, '200 {"n":1}')
            assert.deepEqual([api.seen, api.n], [[['OPTIONS', from], ['POST', from]], 1])
        })

        it('is allowed: the page can also read a failure', async function() {
            let init = { ...JSON_POST, headers: { ...JSON_POST.headers, authorization: 'Bearer no' } }
            let { text, api } = await run((from) => ({ allowedOrigins: [from] }), { init })
            assert.deepEqual([text, api.n], ['401 {"err":"unauthorized","code":"unauthorized"}', 0])
        })

        it('is allowed: a request with credentials to an unknown path can read the 404 when routes.cors of the server has credentials', async function() {
            for (let [cors, text] of [[{ credentials: true }, '404 {"err":"not found","code":"notFound"}'], [true, 'TypeError']]) {
                let r = await run((from) => ({ allowedOrigins: [from] }), { init: { credentials: 'include' }, path: '/none', serverOpt: { routes: { cors } } })
                assert.equal(r.text, text, JSON.stringify(cors))
            }
        })

        it('is allowed: opt.tokenHeader is in the allowed headers of the preflight', async function() {
            let init = { ...JSON_POST, headers: { 'x-my-key': TOKEN, 'content-type': 'application/json' } }
            let { text, from, api } = await run((from) => ({ allowedOrigins: [from], tokenHeader: 'x-my-key' }), { init })
            assert.equal(text, '200 {"n":1}')
            assert.deepEqual(api.seen, [['OPTIONS', from], ['POST', from]])
        })

        for (let [name, opt] of [
            ['allowedOrigins is not given', {}],
            ['only another origin is listed', { allowedOrigins: ['http://127.0.0.1:1'] }],
            ['only self is listed', { allowedOrigins: ['self'], allowedHosts: ['127.0.0.1'] }],
        ]) {
            it(`${name}: the preflight is refused and the POST is not sent`, async function() {
                let { text, from, api } = await run(() => opt)
                assert.equal(text, 'TypeError')
                assert.deepEqual([api.seen, api.n], [[['OPTIONS', from]], 0])
            })
        }

        it('a POST that needs no preflight is refused before the handler', async function() {
            let init = { method: 'POST', mode: 'no-cors', body: 'a' }
            let { from, api } = await run(() => ({ usePublic: true }), { init })
            assert.deepEqual([api.seen, api.n], [[['POST', from]], 0])
        })

        it('a sandboxed page sends the Origin null: refused, unless every origin is allowed', async function() {
            let headers = { 'content-security-policy': 'sandbox allow-scripts' }
            let r = await run((from) => ({ allowedOrigins: [from] }), { headers })
            assert.deepEqual([r.text, r.api.seen, r.api.n], ['TypeError', [['OPTIONS', 'null']], 0])
            let r2 = await run(() => ({ allowedOrigins: '*' }), { headers })
            assert.deepEqual([r2.text, r2.api.seen, r2.api.n], ['200 {"n":1}', [['OPTIONS', 'null'], ['POST', 'null']], 1])
        })

    })

})
