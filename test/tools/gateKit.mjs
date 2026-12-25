import assert from 'assert/strict'
import http from 'http'
import http2 from 'http2'
import net from 'net'
import Hapi from '@hapi/hapi'
import genGate from '../../src/_genGate.mjs'


//測試共用工具: 全部對真實之Hapi.server()執行, 只聽127.0.0.1且由系統配發埠


export let TOKEN = 'tok-1234567890'
export let AUTH = { authorization: `Bearer ${TOKEN}` }
export let JSON_TYPE = { 'content-type': 'application/json' }
export let BIN_TYPE = { 'content-type': 'application/octet-stream' }


//LIMITS, 縮短之本體時限(正式值由api-limits.test.mjs斷言); 三者相異, 使套錯時限者可由耗時看出
export let LIMITS = { grace: 300, special: 600, discard: 900 }


export let sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))


//until, 等條件成立(以輪詢觀察狀態, 不以固定延時); 逾時拋錯, ms只防懸置
export let until = async (fun, name = 'condition', ms = 10000) => {
    let end = Date.now() + ms
    while (!fun()) {
        if (Date.now() > end) {
            throw new Error(`${name} is not reached in time`)
        }
        await sleep(5)
    }
}


//call, 以node之http送出一個請求, 不跟隨連線池; status為狀態碼, 或連線中斷之錯誤碼, 或'HANG'(逾ms仍無結果, 由本函數中斷)
//cut為收到標頭後才中斷者之錯誤碼; partial為只送出body而不結束請求; tail為{ ms, body }, 於ms後送出其餘本體並結束
//leave為回傳promise之函數, 完成時用戶端即離開(status亦為'HANG'): 離開之時點依伺服器端之狀態而定, 不以固定毫秒數
export let call = (port, method, path, { headers = {}, body, ms = 8000, partial = false, tail = null, leave = null } = {}) => new Promise((resolve) => {
    let t0 = Date.now()
    if (body !== undefined && !partial && tail === null && !Array.isArray(headers) && headers['content-length'] === undefined && headers['transfer-encoding'] === undefined) {
        headers = { ...headers, 'content-length': String(Buffer.byteLength(body)) }
    }
    let timers = []
    let req = null
    let done = (r) => {
        timers.forEach(clearTimeout)
        req.destroy()
        resolve({ ms: Date.now() - t0, ...r })
    }
    req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
        let chunks = []
        let out = () => ({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => done(out()))
        res.on('error', (err) => done({ ...out(), cut: err.code }))
    })
    req.on('error', (err) => done({ status: err.code || err.message }))
    timers.push(setTimeout(() => done({ status: 'HANG' }), ms))
    if (leave !== null) {
        leave().then(() => done({ status: 'HANG' }))
    }
    if (body !== undefined) {
        req.write(body)
    }
    if (tail !== null) {
        timers.push(setTimeout(() => req.end(tail.body), tail.ms))
    }
    else if (!partial) {
        req.end()
    }
})


//rawCall, 以原始文字送出一個HTTP/1.1或1.0請求(node之用戶端會自行補上或改寫標頭); lines為請求行與各標頭, 沒有Connection者另加Connection: close; 伺服器關閉連線後才回傳
//more為promise, 完成時送出其值(文字), 接在body之後
export let rawCall = (port, lines, body = '', more = null) => new Promise((resolve, reject) => {
    let text = ''
    let last = lines.some((v) => /^connection:/i.test(v)) ? [] : ['Connection: close']
    let sock = net.connect(port, '127.0.0.1', () => sock.write([...lines, ...last, '', body].join('\r\n')))
    let timer = setTimeout(() => sock.destroy(new Error('no reply in time')), 8000)
    if (more !== null) {
        more.then((v) => sock.write(v))
    }
    sock.on('data', (d) => {
        text += d
    })
    sock.on('error', reject)
    sock.on('close', () => {
        clearTimeout(timer)
        let i = text.indexOf('\r\n\r\n')
        let [first, ...rows] = text.slice(0, i).split('\r\n')
        let headers = Object.fromEntries(rows.map((v) => [v.slice(0, v.indexOf(':')).toLowerCase(), v.slice(v.indexOf(':') + 1).trim()]))
        resolve({ status: Number(first.split(' ')[1]), headers, body: text.slice(i + 4) })
    })
})


//genH2, 使伺服器以HTTP/2(不加密)服務之設定
export let genH2 = () => ({ listener: http2.createServer(), tls: false })


//call2, 以HTTP/2送出一個請求, 等到該串流關閉才回傳; rst為串流關閉之代碼(0為正常), cut為串流之錯誤碼, 逾ms仍未關閉者isHang為true
//stay為送出body而不結束請求; tail與leave同call
export let call2 = (port, method, path, { headers = {}, body, ms = 8000, stay = false, tail = null, leave = null } = {}) => new Promise((resolve) => {
    let out = { status: 'NONE', headers: {}, body: '' }
    let client = http2.connect(`http://127.0.0.1:${port}`)
    client.on('error', () => {})
    let req = client.request({ ':method': method, ':path': path, ...headers }, { endStream: body === undefined })
    let timer = null
    let timerTail = null
    let done = (r) => {
        clearTimeout(timer)
        clearTimeout(timerTail)
        client.destroy()
        resolve({ ...out, rst: req.rstCode, ...r })
    }
    timer = setTimeout(() => done({ isHang: true }), ms)
    req.setEncoding('utf8')
    req.on('response', (h) => {
        out.status = h[':status']
        out.headers = h
    })
    req.on('data', (d) => {
        out.body += d
    })
    req.on('error', (err) => {
        out.cut = err.code
    })
    req.on('close', () => done({}))
    if (body !== undefined) {
        req.write(body)
        if (tail !== null) {
            timerTail = setTimeout(() => req.end(tail.body), tail.ms)
        }
        else if (!stay) {
            req.end()
        }
    }
    if (leave !== null) {
        leave().then(() => req.close(http2.constants.NGHTTP2_CANCEL))
    }
})


//brief, 狀態碼與本體之一行文字
export let brief = (r) => `${r.status} ${r.body === undefined ? '' : r.body}`.trim()


//fail, 內建失敗形狀之一行文字
export let fail = (status, err, code) => `${status} ${JSON.stringify({ err, code })}`


export let F401 = fail(401, 'unauthorized', 'unauthorized')
export let F403 = fail(403, 'forbidden', 'forbidden')
export let F404 = fail(404, 'not found', 'notFound')
export let F413 = fail(413, 'payload too large', 'bodyTooLarge')
export let F500 = fail(500, 'internal server error', 'handlerError')
export let F500_REPLY = fail(500, 'internal server error', 'badResponse')


//isLoopback, 是否為本機位址
let isLoopback = (args) => {
    let [o] = args
    let first = Array.isArray(o) ? o[0] : o //net內部以[options, cb]陣列呼叫
    let host = typeof first === 'object' && first !== null ? first.host : args[1]
    return host === undefined || ['127.0.0.1', 'localhost', '::1'].includes(host)
}


/**
 * 登錄每案之前後處理, 並回傳啟動伺服器之工具
 *
 * 每案: 收集主控台輸出(console.error、console.warn)與未處理之rejection, 攔下非本機之連線; 案末關閉全部伺服器後斷言兩者皆為空
 *
 * @returns {Object} 回傳物件{ logs, start, one }
 */
export function useKit() {
    let kit = { logs: [], servers: [], rejections: [], blocked: [] }
    let raw = {}
    let onRejection = (err) => kit.rejections.push(err)

    beforeEach(() => {
        for (let k of ['logs', 'servers', 'rejections', 'blocked']) {
            kit[k].length = 0
        }
        for (let k of ['error', 'warn']) {
            raw[k] = console[k]
            console[k] = (...args) => kit.logs.push({ level: k, args })
        }
        raw.connect = net.Socket.prototype.connect
        net.Socket.prototype.connect = function (...args) {
            if (!isLoopback(args)) {
                kit.blocked.push(args)
                throw new Error('only loopback connections are allowed in tests')
            }
            return raw.connect.apply(this, args)
        }
        process.on('unhandledRejection', onRejection)
    })

    afterEach(async () => {
        for (let server of kit.servers) {
            await server.stop({ timeout: 50 })
        }
        await new Promise((resolve) => setImmediate(resolve))
        await new Promise((resolve) => setImmediate(resolve))
        console.error = raw.error
        console.warn = raw.warn
        net.Socket.prototype.connect = raw.connect
        process.off('unhandledRejection', onRejection)
        assert.deepEqual(kit.rejections, [], 'no unhandled rejections')
        assert.deepEqual(kit.blocked, [], 'no connections outside the loopback')
    })

    //newServer, 建立伺服器並登記於案末關閉
    kit.newServer = (serverOpt) => {
        let server = Hapi.server({ port: 0, host: '127.0.0.1', ...serverOpt })
        kit.servers.push(server)
        return server
    }

    //start, 建立伺服器與關卡並啟動; before與after為attach之前、route之後之處理; results為各請求於response事件時之resultOf
    kit.start = async ({ opt = {}, defs = [], attach, serverOpt, server, limits = LIMITS, before, after, noStart = false } = {}) => {
        server = server || kit.newServer(serverOpt)
        let isOpen = ['token', 'verify', 'usePublic'].some((k) => k in opt)
        let gate = genGate(isOpen ? opt : { token: TOKEN, ...opt }, limits)
        let results = []
        server.events.on('response', (req) => results.push(gate.resultOf(req)))
        if (before) {
            await before(server, gate)
        }
        gate.attach(server, attach)
        gate.route(typeof defs === 'function' ? defs(gate) : defs)
        if (after) {
            await after(server, gate)
        }
        if (!noStart) {
            await server.start()
        }
        return { server, gate, results, port: server.info.port, call: (...args) => call(server.info.port, ...args) }
    }

    //one, 只有一條路由(path)之伺服器: 對/a送一個請求, 回傳回覆與n(處理函數執行次數)、result(resultOf)
    kit.one = async (handler, { method = 'GET', path = '/a', gate: declared = 'login', options, req = {}, ...cfg } = {}) => {
        let n = 0
        let run = (gate) => function (q, h) {
            n++
            return handler(q, h, gate)
        }
        let m = await kit.start({ ...cfg, defs: (gate) => [{ method, path, gate: declared, options, handler: run(gate) }] })
        let r = await m.call(method, '/a', { headers: AUTH, ...req })
        await until(() => m.results.length > 0, 'the response event')
        await new Promise((resolve) => setImmediate(resolve)) //onPostResponse之紀錄排在response事件之後
        return { ...r, n, result: m.results[0], m }
    }

    //texts, 主控台輸出之文字
    kit.texts = () => kit.logs.map((l) => l.args.map((v) => typeof v === 'string' ? v : JSON.stringify(v)).join(' '))

    //safes, 主控台輸出之摘要物件
    kit.safes = () => kit.logs.map((l) => l.args[1])

    return kit
}


//throwsWith, 斷言同步拋出之訊息逐字相符
export let throwsWith = (fun, message) => {
    assert.throws(fun, (err) => {
        assert.equal(err.message, message)
        return true
    })
}
