# w-serv-gate
A gate for hapi servers: every route declares who can use it, requests are checked before the body is read, and all failures are answered from one place.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-serv-gate.svg?style=flat)](https://npmjs.org/package/w-serv-gate) 
[![license](https://img.shields.io/npm/l/w-serv-gate.svg?style=flat)](https://npmjs.org/package/w-serv-gate) 
[![npm download](https://img.shields.io/npm/dt/w-serv-gate.svg)](https://npmjs.org/package/w-serv-gate) 
[![npm download](https://img.shields.io/npm/dm/w-serv-gate.svg)](https://npmjs.org/package/w-serv-gate) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-serv-gate.svg)](https://www.jsdelivr.com/package/npm/w-serv-gate)

## 定位
為hapi伺服器之路由提供驗證、授權、來源檢查與統一錯誤回覆之關卡

## 何時用 / 不適用
- 適用:自己建立 hapi 伺服器並提供 API,要求每條路由都寫明誰能使用,漏寫者不能啟動
- 適用:套件把路由掛到使用端給的 hapi 伺服器,只管自己的路由
- 適用:未通過驗證之請求不讀本體,且失敗回覆不可帶出例外文字
- 適用:不掛關卡之 hapi 伺服器,只要處置未命中任何路由之請求,或處理函數所回傳之串流出錯(見〈沒有掛關卡之伺服器〉)
- 不適用:建立帳號、發權杖、存工作階段;驗證由 `opt.verify` 決定
- 不適用:輸入內容之檢測(用路由之 `options.validate`)、限流、排隊
- 不適用:WebSocket 與直接掛在 `server.listener` 上之監聽器,它們不經過 hapi 之請求流程
- 不適用:包含前後端通訊與資料同步之完整服務,請用 `w-serv-hapi`

## API 一覽
<!-- wpt:api:start files=createServGate.mjs,genExtMiss.mjs,isNoPath.mjs,holdStream.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| createServGate | opt, [opt.token], [opt.verify], [opt.can], [opt.usePublic], [opt.nameVerify], [opt.nameExternal], [opt.nameSelfGuarded], [opt.tokenHeader], [opt.checkTimeoutMs], [opt.allowedHosts], [opt.allowedOrigins], [opt.toReply], [opt.tag], [opt.funLog], [opt.logDetail] | 建立hapi伺服器之關卡: 每條路由寫明誰能使用, 請求先過關卡才讀本體、才執行處理函數, 失敗一律由同一個出口回覆 |
| genExtMiss | server, [opt], [opt.onlyBody] | 產生hapi之onRequest擴充函數: 未命中任何路由之請求, 於收取本體之前即回覆 |
| isNoPath | req | 判斷hapi請求之目標是否不含路徑 |
| holdStream | res | 使處理函數所回傳之串流出錯時, 服務照常且該請求得以結束 |

<!-- wpt:api:end -->

## Installation
```alias
npm i w-serv-gate @hapi/hapi
```

`@hapi/hapi` 由使用端安裝並建立伺服器,本套件不匯入它.須為 21.4.15 以上之 21 版:接收本體(含解壓、multipart 與存檔)之途中出錯者,由 hapi 該版起所帶之 `@hapi/subtext` 處置.

`createServGate` 以套件名稱匯入;其餘三個函數以檔案匯入,如 `import genExtMiss from 'w-serv-gate/src/genExtMiss.mjs'`.

## 用法

使用順序固定:`createServGate` → `gate.attach(server)` → `gate.route(定義)` → `server.start()`.設定不合時同步拋錯,伺服器不會以少一道檢查之狀態啟動.

### 自建伺服器,一組權杖

```js
//example: ex1
import Hapi from '@hapi/hapi'
import createServGate from 'w-serv-gate'

//MY_TOKEN 沒設定時, 此行拋錯而不啟動
let gate = createServGate({
    token: process.env.MY_TOKEN,
    allowedOrigins: ['https://app.example.com'],
})

let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
gate.attach(server)

let checkNums = (v) => {
    if (!v || !Array.isArray(v.nums) || !v.nums.every(Number.isFinite)) {
        throw new Error('nums must be an array of numbers')
    }
    return v
}

gate.route([
    {
        method: 'GET',
        path: '/health',
        gate: 'public',
        handler: () => ({ status: 'ok' }),
    },
    {
        method: 'POST',
        path: '/api/sum',
        gate: 'login',
        options: { payload: { maxBytes: 100 * 1024 }, validate: { payload: checkNums } },
        handler: (req) => ({ sum: req.payload.nums.reduce((a, b) => a + b, 0) }),
    },
])

await server.start()
```

呼叫端:

```txt
let r = await fetch('http://127.0.0.1:8080/api/sum', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ nums: [1, 2] }),
})
let v = await r.json()      // 成功 { sum: 3 };失敗 { err: 'unauthorized', code: 'unauthorized' }
if (!r.ok) throw new Error(v.err)
```

### 多使用者、權限、自訂回覆形狀與存取紀錄

```js
//example: ex2
import Hapi from '@hapi/hapi'
import createServGate from 'w-serv-gate'

let users = new Map([
    [process.env.ANN_TOKEN, { id: 'ann', rights: ['item.remove'] }],
    [process.env.BOB_TOKEN, { id: 'bob', rights: [] }],
])
let items = new Map([['1', { id: '1', name: 'first' }]])
let removeItem = async (id) => {
    if (id === 'locked') throw new Error('EBUSY: /data/items.db')
    items.delete(id)
}

let gate = createServGate({
    verify: async ({ token }) => token !== '' && users.has(token), //沒帶權杖時token為空字串
    can: async ({ name, token }) => users.get(token).rights.includes(name),
    allowedHosts: ['127.0.0.1', 'localhost'],
    allowedOrigins: ['self'],
    toReply: ({ kind, msg, data }) => ({ ...data, ok: false, error: msg, code: kind }),
})

let server = Hapi.server({ port: 8080, host: '127.0.0.1' })

let records = []
server.events.on('response', (req) => {
    let { gate: declared, kind, status } = gate.resultOf(req)
    records.push({ route: `${req.method} ${req.route.path}`, declared, kind, status })
})

gate.attach(server)
gate.route([
    {
        method: 'GET',
        path: '/me',
        gate: 'login',
        handler: (req) => ({ id: users.get(gate.tokenOf(req)).id }),
    },
    {
        method: 'GET',
        path: '/items/{id}',
        gate: 'login',
        handler: (req) => {
            let item = items.get(req.params.id)
            if (item === undefined) throw gate.genFail('itemNotFound', 404, 'the item is not found')
            return item
        },
    },
    {
        method: 'DELETE',
        path: '/items/{id}',
        gate: { can: 'item.remove' },
        options: { timeout: { server: 30000 } },
        handler: async (req) => {
            try {
                await removeItem(req.params.id)
            }
            catch (err) {
                //原始錯誤只進伺服器端紀錄
                throw gate.genFail('storeBusy', 503, 'the store is busy', { data: { retry: 'after_1s' }, cause: err })
            }
            return { ok: true }
        },
    },
])

await server.start()
```

Bob 刪除時得到 403 與 `{ "ok": false, "error": "forbidden", "code": "forbidden" }`.Ann 刪除 `locked` 時得到 503 與 `{ "retry": "after_1s", "ok": false, "error": "the store is busy", "code": "storeBusy" }`,主控台只有一行摘要,沒有檔案路徑.

### 套件把路由掛到使用端給的伺服器

套件收 `opt.verify`,未給時公開並提示;伺服器由使用端給時只管自己之路由.

```js
//example: ex3
import fs from 'node:fs'
import path from 'node:path'
import Hapi from '@hapi/hapi'
import createServGate from 'w-serv-gate'

function MyFiles(server, opt = {}) {
    let hasVerify = opt.verify !== undefined && opt.verify !== null
    let gate = createServGate({
        verify: opt.verify, //給了而不是函數者, 由關卡拋錯
        usePublic: !hasVerify,
        nameVerify: 'opt.verify of MyFiles',
        tag: 'my-files',
    })
    gate.attach(server, { external: true })

    let fpOf = (req) => {
        if (!/^\w[\w-]*\.\w+$/.test(req.params.name)) throw gate.genFail('badName', 400, 'invalid file name')
        return path.join(opt.dir, req.params.name)
    }

    gate.route([
        {
            method: 'GET',
            path: '/files/{name}',
            gate: 'login',
            handler: async (req, h) => {
                let fp = fpOf(req)
                let fh = await fs.promises.open(fp).catch((err) => {
                    throw gate.genFail('fileNotFound', 404, 'the file is not found', { cause: err })
                })
                return h.response(fh.createReadStream()).type('application/octet-stream')
            },
        },
        {
            method: 'PUT',
            path: '/files/{name}',
            gate: 'login',
            options: { payload: { output: 'stream', maxBytes: 1024 * 1024 * 1024 } },
            handler: async (req) => {
                await fs.promises.writeFile(fpOf(req), req.payload)
                return { ok: true }
            },
        },
    ])
    return { table: gate.table }
}

//使用端
let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
server.route({ method: 'GET', path: '/own', handler: () => 'own route' })
let files = MyFiles(server, {
    dir: process.env.MY_DIR,
    verify: ({ token }) => token === process.env.MY_TOKEN && token !== '',
})
await server.start()
```

`files.table()` 會列出 `/own` 而其 `gate` 為 `null`:外部模式不管別人之路由,但看得到.

## 選項

`createServGate(opt)` 回傳 `{ attach, route, check, table, tokenOf, resultOf, genFail, log }`.

「嚴格」指給了而無效就拋錯;「一般」指給了而無效就改用預設.`undefined` 與 `null` 視為未給.表外之鍵一律拋錯:安全類選項拼錯而被忽略時,伺服器會少一道檢查而沒有人知道.

| 鍵 | 型別 | 預設 | 無效時 |
|---|---|---|---|
| `token` | 字串,1 至 4096 個可見 ASCII 字元、無空白 | 未給 | 嚴格;空字串亦為無效 |
| `verify` | 函數 `({ token, method, path, req }) => Boolean` 或 Promise | 未給 | 嚴格 |
| `can` | 函數 `({ name, token, method, path, req }) => Boolean` 或 Promise | 未給 | 嚴格 |
| `usePublic` | 布林;`true` 為不驗證 | `false` | 嚴格 |
| `nameVerify` | 非空字串;不驗證時之提示所列選項名稱 | `'opt.token or opt.verify'` | 一般 |
| `nameExternal`、`nameSelfGuarded` | 非空字串;`gate.attach` 與啟動檢查之錯誤訊息所列選項名稱,供包裝本套件者代入自己之選項名稱 | `'opt.external'`、`'opt.selfGuarded'` | 一般 |
| `tokenHeader` | 權杖所在之 HTTP 標頭名稱 | `'authorization'` | 嚴格 |
| `checkTimeoutMs` | `verify`、`can` 與路由自己之檢查函數(見〈由路由自己檢查〉)各自之時限,整數 1 至 2147483647 毫秒 | `10000` | 一般 |
| `allowedHosts` | 非空陣列,各項為主機名稱或 IP(可帶埠,埠不比對;IPv6 須加中括號,如 `[::1]`) | 未給(不比對) | 嚴格 |
| `allowedOrigins` | `'*'`,或由 `'self'` 與來源(如 `https://a.b:8080`,或自訂協定之 `app://main`)組成之陣列 | 見〈來源〉 | 嚴格 |
| `toReply` | 函數,改寫失敗回覆之本體,見〈失敗回覆之形狀〉 | 內建形狀 | 一般 |
| `tag` | 非空字串,紀錄之前綴 | `'w-serv-gate'` | 一般 |
| `funLog` | 函數 `(label, safe, detail) => {}` | 寫主控台 | 一般 |
| `logDetail` | 布林,恰為 `true` 才生效 | `false` | 一般 |

- `token`、`verify`、`usePublic: true` 三者須恰給一種.
- `token` 不接受空字串:環境變數沒設好時,不可變成不驗證.
- `allowedOrigins` 含 `'self'` 時須給 `allowedHosts`.

### 檢查函數

- 結果等候後恰為 `true` 才通過.拋錯、reject、逾時、`1`、`'true'`、物件、`undefined` 一律拒絕,處理函數不執行.
- `verify` 不通過回 401;`can` 不通過回 403.`can` 於 `verify` 通過後才呼叫;`usePublic: true` 時宣告 `{ can }` 之路由仍會呼叫 `can`.
- `token` 為請求所帶之權杖,沒有則為 `''`(此時仍會呼叫 `verify`).`path` 為路由樣板(如 `/items/{id}`).此時 `req.payload` 尚未讀取.
- `opt.token` 模式以兩邊之 SHA-256 做固定時間比較.

### 來源

- **權杖標頭**:`authorization` 只接受 `Bearer <權杖>`;其他標頭取整個標頭值,並自動加入 CORS 之允許標頭.整個值只去除頭尾之空格與 Tab,其間可有空白與非 ASCII 字元(後者為 Node 以 latin1 解讀之結果):`x-auth: Token abc` 之 `token` 為 `Token abc`,`cookie: sid=a; lang=b` 之 `token` 為 `sid=a; lang=b`.`opt.token` 比對的是整個值,值內另有前綴或其他項目者改用 `opt.verify` 自行取出.同一標頭出現兩次以上視為沒有權杖;HTTP/2 之 `cookie` 例外,請求端可將它拆成數個標頭送出,此時取以 `; ` 接回之值.外部模式而未給 `allowedOrigins` 時不會自動加入:由該伺服器之 `routes.cors.additionalHeaders` 加上;寫在路由之 `options.cors` 者,只在該伺服器已設 `routes.cors` 時有效.
- **Host**:給了 `allowedHosts` 才比對,不比對大小寫與埠.不論有無 `allowedHosts`,帶兩個以上之 Host 標頭,或請求行寫成完整網址而其主機與 Host 標頭不同者,一律拒絕.
- **Origin**:沒有 Origin 標頭者(命令列、伺服器間之呼叫)一律通過.

| `allowedOrigins` | 自建伺服器 | 外部伺服器(`external: true`) |
|---|---|---|
| 未給 | 帶 Origin 者一律 403,不輸出 CORS 標頭 | 不檢查,不更動 CORS |
| `[]` | 帶 Origin 者一律 403 | 同左(只限關卡之路由) |
| `['https://a.b']` | 只允許所列者,並輸出 CORS 標頭 | 同左(只限關卡之路由) |
| 含 `'self'` | 另允許與本服務同源者:Origin 之主機與埠等於 Host 標頭(省略埠與寫出該協定之預設埠視為相同) | 同左 |
| `'*'` | 全部允許並輸出 CORS 標頭 | 同左 |

- **服務自己有網頁者一律用 `'self'` 或 `'*'`**:瀏覽器對同源之 POST、PUT、DELETE 會帶 Origin;同源之 ES 模組(`<script type="module">`)、網頁字型、帶 `crossorigin` 之資源雖為 GET 也可能會帶(Chromium 實測會帶),不允許即 403.
- **自訂協定**:桌面或行動殼層之網頁可列其來源(如 `app://main`、`capacitor://localhost`):小寫之協定與主機,可帶埠,不含路徑,與請求所帶之 Origin 逐字相符才通過.`'self'` 不適用於自訂協定.瀏覽器對 `file:` 網頁、`sandbox` 之 `iframe` 與 `data:` 網頁送出之 Origin 為 `null`(Chromium 實測),不可列入,除 `'*'` 外一律拒絕;殼層送出 `null` 者亦同,須由殼層把該協定登記為有來源之協定.
- 允許之來源於未知路徑之 404 與被拒之預檢亦帶 CORS 標頭,網頁讀得到失敗內容.自建伺服器之 `routes.cors` 設 `credentials: true` 者,該處另帶 `access-control-allow-credentials` 與 `access-control-expose-headers`;只在路由之 `options.cors` 設者不含未知路徑,因其不屬任何路由.
- 自建伺服器另設 `routes.cors` 時,被關卡拒絕之來源仍得不到 CORS 標頭.
- `selfGuarded` 之路由(見〈兩種掛載模式〉)不由關卡輸出 CORS 標頭:由該路由自己之 `options.cors` 或伺服器之 `routes.cors` 決定.關卡只決定來源能不能進來.

## 路由之宣告

在 hapi 之路由定義加一個頂層鍵 `gate`:

| `gate` | 誰能使用 |
|---|---|
| `'public'` | 任何人(仍查 Host 與 Origin) |
| `'login'` | `opt.token` 相符或 `opt.verify` 為 `true` 者 |
| `{ can: '名稱' }` | 同 `'login'`,且 `opt.can` 為 `true` 者 |
| `{ check: 函數 }` | 該函數為 `true` 者,見〈由路由自己檢查〉 |

- 整批先檢查完才註冊,任一條不合就一條都不註冊.沒寫或寫錯 `gate` 者一次全部列出.由 hapi 自己拒絕者(如路徑重複、未知之 hapi 設定)不在此檢查內:同批中排在前面者已經註冊,且仍受關卡保護.
- 頂層只收 `method`、`path`、`vhost`、`handler`、`options`、`gate`;把這種定義直接交給 `server.route` 會拋錯,不會變成一條沒有檢查之路由.
- `HEAD` 不另外宣告(宣告者由 hapi 拒絕):`GET` 與 `*` 之路由即處理同一路徑之 `HEAD`,檢查相同.
- 不可使用之 hapi 設定:`options` 之函數形式、`options.handler`、`options.rules`、`options.json`、`options.ext.onPreAuth`、`options.ext.onPreResponse`、`options.ext.onPostResponse`;`options.payload.failAction` 限 `'error'`;`options.state.failAction` 限 `'error'`、`'log'`、`'ignore'`;`options.validate.failAction` 限 `'error'` 或函數;`options.cors` 限物件(不可為布林)且不可含 `origin`:來源一律由 `opt.allowedOrigins` 決定,沒有逐路由關閉之設定;伺服器不可設 `routes.json.escape`,也不可設 `routes.ext` 之 `onPreAuth`、`onPreResponse`、`onPostResponse`(改用 `server.ext`),外部模式亦同.
- `server.rules` 與物件形式處理函數之 `defaults` 不可給 `ext`:`gate.route` 拋錯並列出路由,已註冊之該路由一律回 403 `undeclared`.改寫在路由之 `options.ext` 或 `server.ext`.兩者所給之 `pre`、`failAction` 與 `ext` 之 `onPreAuth`、`onPreResponse`、`onPostResponse` 由關卡之設定取代而不執行,也不拋錯;伺服器之 `routes.ext` 已設同一擴充點者,所給之該擴充點亦同.
- 其餘照常可用:`validate`、`payload`、`timeout`、`pre`、`bind`、`app`、`tags`、`response.schema`、`ext.onPreHandler`、`ext.onPostHandler`,以及 `handler: { directory }` 等物件形式.伺服器之 `routes.ext` 可設 `onCredentials`、`onPostAuth`、`onPreHandler`、`onPostHandler`,於關卡之路由與寫在 `options.ext` 者相同.
- 伺服器啟動後仍可呼叫 `gate.route`.

### 由路由自己檢查

身分不由 `opt.token`、`opt.verify` 判斷之路由(如由另一台伺服器呼叫、權杖在網址參數者),宣告 `{ check: 函數 }`,於收取本體之前先驗:

```js
//example: ex5
import Hapi from '@hapi/hapi'
import createServGate from 'w-serv-gate'

let gate = createServGate({ token: process.env.MY_TOKEN })
let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
gate.attach(server)

//此介面之呼叫端以本體之state判斷成敗, 故以200回覆
let refused = { reply: { status: 200, body: { state: 'error', msg: 'invalid token' } } }
let checkSync = ({ req }) => {
    let { token } = req.query
    let isSame = typeof token === 'string' && token !== '' && token === process.env.SYNC_TOKEN
    return isSame ? true : refused
}

gate.route([
    { method: 'GET', path: '/me', gate: 'login', handler: () => ({ id: 'me' }) },
    { method: 'POST', path: '/sync', gate: { check: checkSync }, handler: (req) => ({ state: 'success', msg: req.payload }) },
])

await server.start()
```

- 函數之引數同 `opt.verify`:`{ token, method, path, req }`,可回傳 Promise,受 `checkTimeoutMs` 限制.此時 `req.payload` 尚未讀取.
- 取代 `opt.token`、`opt.verify` 與 `opt.can`,三者皆不呼叫;`usePublic: true` 時照常執行.Host 與 Origin 仍由關卡先查.
- 結果等候後恰為 `true` 才通過;為 `{ reply }` 者以其內容回覆;`false`、其他值、拋錯、reject、逾時一律為內建之 401.不通過者不讀本體,處理函數不執行.
- 宣告物件只可有 `check` 一個鍵且須為函數,否則註冊時拋錯:不可與 `can` 並用.
- `reply` 為 `{ status, body, headers }`,不可有其他鍵,任一項不合即以內建之 401 回覆,`reasonCode` 為 `checkBadValue`:

| 鍵 | 內容 | 預設 |
|---|---|---|
| `status` | 200,或 400 至 599 之整數 | `401` |
| `body` | 純物件,以 JSON 送出,不經 `toReply` | 必須 |
| `headers` | 物件,只收 `retry-after` 與 `allow`,值為 1 至 128 個可見 ASCII 字元或空格 | `{}` |

- `body` 會送給沒有通過檢查之請求端,只能放固定文字與可公開之資料.
- 不論 `status` 為何,`resultOf` 與紀錄之 `kind` 皆為 `unauthorized`.以 200 回覆不通過者,成敗須看 `kind`.

## 兩種掛載模式

```txt
gate.attach(server, { external = false, selfGuarded = [] })
```

| 項目 | 自建 | 外部(`external: true`) |
|---|---|---|
| 沒經 `gate.route` 也沒列入 `selfGuarded` 之路由 | 伺服器不能啟動,並列出全部;啟動後才加入者一律 403 | 不管 |
| 未知路徑、CORS 預檢 | 查來源,404 為關卡之回覆形狀 | 不管,為該伺服器原本之行為 |
| Host 格式不合 | 403 `badHost` | hapi 之 400 與其形狀 |
| 請求目標不含路徑(如 `x://主機`;`http`、`https` 等網址只有主機名稱者,路徑為 `/`,不屬此列) | 查來源,400 `badRequest` | 400 `badRequest`,為關卡之回覆形狀 |
| 掛到 `server.ext` 之函數 | `onRequest`、`onPreAuth`、`onPreResponse`、`onPreStart` 各一 | `onRequest` 一個,處理上一列之請求與關卡自己之路由,其餘原樣通過 |
| 同一伺服器可掛幾個關卡 | 自建者一個;另有外部模式之關卡者,須把其路由列入 `selfGuarded` | 不限 |
| 掛載時機 | 伺服器啟動(或 `initialize`)之前 | 不限 |

`external` 與 `selfGuarded` 以外之鍵一律拋錯.`selfGuarded` 只用於自建模式:由別的套件或另一個關卡註冊且自己做驗證之路由清單,各項為 `{ method, path, vhost }`(`vhost` 可省略).列入者關卡只查 Host 與 Origin,不做驗證,其錯誤也不經關卡之出口.

自建伺服器啟動時若有路由不是由本關卡註冊,`server.start()` 拋出下列訊息並列出全部:

```txt
attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (GET /a, POST /b)
```

原因有三種:

1. 路由是自己或外掛以 `server.route` 加入的(含於 hapi 之 `route` 事件內複製關卡之路由設定者):改用 `gate.route`;由別的套件註冊且自己做驗證者,列入 `gate.attach` 之 `selfGuarded`.
2. 伺服器是別人的而沒有給 `external: true`:給了之後只管自己之路由.
3. 同一伺服器掛了兩個以上之關卡,而其中有自建者:自建之關卡把其他關卡之路由視為沒有宣告.請只留一個;必須並存者,下列兩種擇一:
    - 只有一個以自建模式掛載,把其他關卡之路由列入它的 `selfGuarded`;其他關卡以 `external: true` 掛載.只把其他關卡改為 `external: true` 而不列入,仍不能啟動.
    - 全部以 `external: true` 掛載.此時未知路徑與預檢沒有關卡保護,沒有宣告之路由也不會使啟動失敗.

`selfGuarded` 所列而沒有註冊者,訊息為 `attach: invalid opt.selfGuarded of gate.attach: must be registered routes (GET /c)`.

伺服器設有 `auth.default` 者(多見於外部伺服器),也會套用到關卡之路由:通過關卡之請求仍須再通過該驗證.不要套用者,於該路由寫 `options: { auth: false }`.

外部模式不處置未命中任何路由之請求;該伺服器要處置者,由其宿主掛上 `genExtMiss`(見下節).

## 沒有掛關卡之伺服器

下列三個函數可單獨使用,不需要 `createServGate`:

```js
//example: ex6
import fs from 'node:fs'
import path from 'node:path'
import Hapi from '@hapi/hapi'
import genExtMiss from 'w-serv-gate/src/genExtMiss.mjs'
import holdStream from 'w-serv-gate/src/holdStream.mjs'

let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
server.route({
    method: 'GET',
    path: '/file',
    handler: () => {
        let r = fs.createReadStream(path.join(process.env.MY_DIR, 'data.bin'))
        holdStream(r)
        return r
    },
})
server.ext('onRequest', genExtMiss(server))
await server.start()
```

### genExtMiss:未命中路由之請求

```txt
genExtMiss(server, { onlyBody = false }) => (req, h) => 回覆或 h.continue
```

hapi 對未命中任何路由之請求,先收下並丟棄整個本體才回 404.把 `genExtMiss(server)` 掛於 `onRequest` 後,於收取本體之前即回覆,本體未收完之 HTTP/1.1 連線隨之關閉.

| 請求 | 預設 | `onlyBody: true` |
|---|---|---|
| 命中路由者 | 放行 | 放行 |
| 未命中(含方法不合、`vhost` 不合) | 404 | 帶本體者 404,其餘放行由 hapi 回覆 |
| 帶參數之路由,其路徑無法解碼 | 400 | 帶本體者 400,其餘放行由 hapi 回覆 |
| 請求目標不含路徑(見 `isNoPath`) | 400 | 帶本體者 400,其餘放行,hapi 可能不回覆 |
| CORS 預檢(`OPTIONS` 不帶本體) | 放行 | 放行 |
| `OPTIONS` 帶本體而沒有自己之路由 | 404 | 404 |

- 「帶本體」指有 `transfer-encoding`,或 `content-length` 大於 0.HTTP/2 之請求未宣告 `content-length` 者視為不帶本體.
- 回覆之狀態碼、本體與標頭同 hapi 自己對該請求之回覆,但不是例外:宿主於 `onPreResponse` 改寫 hapi 之 404 例外者看不到它.須保留該改寫者用 `onlyBody: true`.
- 擴充依註冊次序執行:先於它註冊之 `onRequest`(如改寫網址)先執行,其後者只在放行時執行.
- 何時掛上由宿主決定;掛上或啟動之後才註冊之路由照常可命中.
- `createServGate` 不會自動掛上它:自建模式已由關卡處置未知路徑,不必再掛;外部模式不管別人之路由.
- `server` 不是 hapi 伺服器、`onlyBody` 不是布林或有其他鍵者拋錯.

### isNoPath:請求目標是否不含路徑

`isNoPath(req)` 回傳布林值,供自行寫 `onRequest` 者使用.自訂協定之網址只有主機名稱(如 `x://主機`)與沒有主機名稱之網址(如 `mailto:a`)為 `true`:它們不屬任何路由,hapi 可能不回覆,須自行回 400.`http`、`https` 之網址,以及網址無法解析者(由 hapi 回 400)為 `false`.

### holdStream:處理函數所回傳之串流

`holdStream(res)` 於取得處理函數之結果時即呼叫,之後照常把該結果交給 hapi.`res` 為串流或 `h.response(串流)`;其他任何值不處置.回傳是否為串流之布林值,不拋錯.

- 呼叫後該串流出錯時服務照常.於 hapi 開始送出之前即出錯者中斷連線,沒有例外而關閉者結束回覆,皆不會懸置.
- 出錯而沒有其他監聽者時銷毀該串流.使用端自己掛於該串流之 `error` 監聽,於送出之前出錯者會收到兩次.
- 只處置所給之串流本身:以 `原串流.pipe(轉換串流)` 回傳轉換串流者,改以 `node:stream` 之 `pipeline` 相接.
- 由 `gate.route` 註冊之路由不必呼叫:關卡已處置,且於送出之前出錯者回 500 `badResponse`.

## 其餘成員

| 成員 | 簽章 | 說明 |
|---|---|---|
| `check` | `(定義或其陣列) => {}` | 只檢查路由定義而不註冊,檢查與訊息和 `gate.route` 相同,`attach` 之前亦可呼叫(此時不檢查伺服器之設定).不在內者:由 hapi 自己拒絕者;`server.rules` 與處理函數之 `defaults` 所給之 `ext`,只有 `gate.route` 於註冊時查得出 |
| `table` | `() => [{ method, path, vhost, gate }]` | 伺服器上實際註冊之全部路由.`gate` 為 `'public'`、`'login'`、`{ can }`、`{ check }`、`'selfGuarded'` 或 `null`(沒有宣告) |
| `tokenOf` | `(req) => String` | 請求所帶之權杖,沒有為 `''`.公開路由上亦可用,但該值未經驗證 |
| `resultOf` | `(req) => { gate, kind, status }` | 本請求之結果,供 `server.events.on('response')` 之紀錄器用.成敗看 `status`(0 表示沒有回覆,或由使用端自行以 `raw.res` 回覆);`kind` 為 `''` 只表示關卡沒有記到失敗:`selfGuarded` 之路由、別人之路由、處理函數自己回之 4xx 與 5xx 亦為 `''`.路由比對前就被拒者(自建伺服器之 Host 或 Origin 不合,請求目標不含路徑)與未知路徑,`gate` 為 `null`.回覆已開始送出後才失敗者,`status` 可能與送出者不同,以 `kind` 為準 |
| `genFail` | `(kind, status, msg, { data, cause }) => Error` | 建立可對外之失敗,由處理函數、`pre` 或 `failAction` 拋出 |
| `log` | `(kind, err) => {}` | 記錄與請求無關之失敗(如定時工作),與請求之失敗共用 `funLog`、`logDetail` 與遮罩,見〈紀錄〉.永不拋錯;`kind` 之格式同 `genFail`,不合者記為 `unknown`;`err` 可省略 |

`genFail` 之 `kind`(1 至 64 個英數字或底線,英文字母開頭)、`msg`(非空字串)、`data`(純物件)都會送給請求端,只能放固定文字與可公開之資料;`status` 為 400 至 599 之整數.原始錯誤放 `cause`,只進伺服器端紀錄.第四個引數只收 `data` 與 `cause`,其他鍵(含拼錯者)忽略而不拋錯.

`genFail` 寫在 `options.validate` 之函數內者無效,回 400 `badRequest`:驗證函數所拋之例外都視為輸入不合,只有 Boom 依其狀態碼回覆(見〈失敗表〉).要回自己之訊息,寫在 `options.validate.failAction`:

```js
//example: ex4
import Hapi from '@hapi/hapi'
import createServGate from 'w-serv-gate'

let gate = createServGate({ token: process.env.MY_TOKEN })
let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
gate.attach(server)

gate.route({
    method: 'POST',
    path: '/notes',
    gate: 'login',
    options: {
        validate: {
            payload: (v) => {
                if (!v || typeof v.text !== 'string') throw new Error('text is missing')
                return v
            },
            failAction: (req, h, err) => {
                throw gate.genFail('textMissing', 422, 'text is required', { cause: err })
            },
        },
    },
    handler: (req) => ({ text: req.payload.text }),
})

await server.start()
```

## 失敗表

未通過第一欄所列檢查者,處理函數都不執行;例外為明白設定不理會失敗者,見表後之說明.「一律」指不論有無 `funLog` 都記錄;「有 `funLog`」指屬請求端造成之拒絕,預設不寫主控台.

| 情況 | `kind` | 狀態碼 | `msg` | 讀本體 | 紀錄 |
|---|---|---|---|---|---|
| 沒帶權杖、權杖不符、`verify` 回 `false` | `unauthorized` | 401 | `unauthorized` | 否 | 有 `funLog` |
| `verify` 拋錯、reject、逾時、回傳其他值 | `unauthorized` | 401 | `unauthorized` | 否 | 一律 |
| 路由自己之 `check` 回 `false`;回 `{ reply }` | `unauthorized` | 401;`reply` 所給 | `unauthorized`;`reply` 所給之本體 | 否 | 有 `funLog` |
| 路由自己之 `check` 拋錯、reject、逾時、回傳其他值 | `unauthorized` | 401 | `unauthorized` | 否 | 一律 |
| `can` 回 `false` | `forbidden` | 403 | `forbidden` | 否 | 有 `funLog` |
| `can` 拋錯、reject、逾時、回傳其他值 | `forbidden` | 403 | `forbidden` | 否 | 一律 |
| Host 不在清單、重複、格式不合 | `badHost` | 403 | `forbidden host` | 否 | 有 `funLog` |
| Origin 不允許(含預檢) | `badOrigin` | 403 | `forbidden origin` | 否 | 有 `funLog` |
| 路由沒有宣告(啟動後繞過關卡加入) | `undeclared` | 403 | `forbidden` | 否 | 一律 |
| 未知路徑,或方法不合 | `notFound` | 404 | `not found` | 收下丟棄,至多 10 秒 | 有 `funLog` |
| 本體或 `content-type` 之格式不合、cookie 不合、`validate` 不通過;帶參數之路由之路徑無法解碼(含預檢;沒有比對到這種路由者為 404 `notFound`);請求目標不含路徑;以 400 回覆之[本體之後還有不合語法之內容](見〈界限〉第 1 點) | `badRequest` | 400 | `bad request` | 是(cookie、路徑與請求目標不合者否) | 有 `funLog` |
| 本體逾 `payload.timeout`,其餘部分在 1 秒內到齊 | `bodyTimeout` | 408 | `request timeout` | 收下丟棄 | 有 `funLog` |
| 串流路由有本體而沒有 `content-length` | `lengthRequired` | 411 | `content-length is required` | 否 | 有 `funLog` |
| 本體超過 `maxBytes`(含解壓後超過) | `bodyTooLarge` | 413 | `payload too large` | 收下丟棄 | 有 `funLog` |
| 內容型別不允許;串流路由帶 `content-encoding`(`payload.parse` 為 `false` 者除外) | `badMediaType` | 415 | `unsupported media type` | 前者收下丟棄,後者否 | 有 `funLog` |
| 路由函數(處理函數、`pre`、`ext`、`failAction`)拋錯、reject,或回傳 `Error`、`undefined`、Symbol(可回傳者見下) | `handlerError` | 500 | `internal server error` | 已讀 | 一律 |
| 回覆無法序列化;回覆之串流已出錯或已關閉 | `badResponse` | 500 | `internal server error` | 已讀 | 一律 |
| 處理函數逾 `options.timeout.server`;路由函數或驗證函數拋出 503 之 Boom | `unavailable` | 503 | `service unavailable` | 已讀 | 一律 |
| 路由函數或驗證函數拋出其他 4xx 之 Boom | 同狀態碼之上列 `kind`,沒有者為 `clientError` | 原狀態碼 | 同狀態碼之上列 `msg`,沒有者為該狀態碼之標準文字小寫(沒有標準文字者為 `bad request`) | 已讀 | 有 `funLog` |
| `throw gate.genFail(...)` | 所給 | 所給 | 所給 | 視拋出處 | 5xx 一律,4xx 有 `funLog` |

- Boom 之訊息不送出,標頭只保留 `retry-after` 與 `allow`(名稱不分大小寫);`connection` 之值恰為 `close` 者亦保留,回覆後關閉連線(限 HTTP/1.1).處理函數拋出 503 以外之 5xx Boom 者為 500 `handlerError`;要回其他 5xx 請用 `genFail`.
- 路由函數可回傳 `h.continue`:處理函數為 204;`pre`、`ext`、`validate.failAction`、`response.failAction` 為繼續往下執行;`pre` 之 `failAction` 不可,仍為 500.`pre` 之 `failAction` 回傳 `undefined` 者為繼續往下執行.
- `pre` 之 `failAction` 為 `'ignore'` 或 `'log'` 者,依 hapi 之定義:該 `pre` 失敗時照常往下執行處理函數,沒有失敗回覆,也不記錄.
- 路由或伺服器把 `state.failAction` 設為 `'ignore'`、`'log'`,或把 `state.parse` 設為 `false` 者,cookie 不合時不回 400,照常往下執行.
- 401 而 `tokenHeader` 為 `authorization` 者帶 `www-authenticate: Bearer`.
- 處理函數以 `h.response(內容).code(409)` 自己回的失敗不是例外,關卡不改寫.
- **未通過驗證而本體很大者**:關卡不收本體,回 401 後斷線.請求端送大檔時可能只看到連線中斷(`ECONNRESET`)而看不到 401,此時應檢查權杖與 `content-length`.
- **以串流送出而沒有 `content-length` 者**(如 `fetch` 之 `body` 給 `fs.createReadStream`):送到串流路由時,不論大小,多半只看到連線中斷而看不到 411.上傳檔案可用 `body: await fs.openAsBlob(檔)`(`fs` 為 `node:fs`),或自行帶 `content-length`.
- **已通過驗證而本體過大者**:剩下之本體收下丟棄後才回 413.以 chunked 送出者(沒有 `content-length`)依 `payload.output` 而異:`'data'`(預設)為連線中斷,`'file'` 為 413,multipart 為 400.
- **本體時限**:適用於全部非串流路由(`GET`、`HEAD` 除外,見〈界限〉第 21 點),含 `output: 'file'` 與 multipart;到期仍未收完者中斷連線.時限為 `payload.timeout`(hapi 預設 10 秒)加 1 秒,自開始讀本體時起算,故收大檔之路由須調高 `payload.timeout` 或設為 `false`.設為 `false` 者,仍在收之本體不限時;已確定不收(過大、型別不允許、multipart 格式不合)而收下丟棄者限 60 秒.型別為 hapi 不認得而沒有設 `payload.allow` 者,收完才會判定不收.
- **串流路由**(`output: 'stream'`)未讀完本體即失敗時,送大檔之請求端可能只看到連線中斷.

不能再回覆者只出現在紀錄與 `resultOf`,請求端看到的是連線中斷(HTTP/2 為該串流以錯誤碼結束):

| 情況 | `kind` | `resultOf` 之 `status` | 紀錄 |
|---|---|---|---|
| 本體在時限內未收完 | `bodyTimeout` | 499 | 有 `funLog` |
| 請求端中途離開(含本體收完後,處理函數或其後之 `onPreResponse` 仍在執行時);以 chunked 送超過 `maxBytes` 之本體而 `output` 為 `'data'` | `aborted` | 499 | 有 `funLog` |
| 回覆串流於開始送出前或送到一半出錯,或沒送完就被關閉 | `sendFailed` | 出錯者 500(例外為 4xx 之 Boom 者亦同),提早關閉者 499;於 `onPreResponse` 內提早關閉而該函數其後才完成者,為原回覆之狀態碼 | 一律 |
| 回覆標頭之值不合法,限 HTTP/1.1(請求端得到 500,為 hapi 之形狀);HTTP/2 不會被發現(`kind` 為 `''`,沒有紀錄):該標頭可能沒有送出或內容被改寫;值含 NUL 字元者整個回覆送不出,回覆為物件或文字時同樣沒有紀錄,為串流時記為 `aborted` | `sendFailed` | 500 | 一律 |

499 為路由之 `options.response.disconnectStatusCode` 之預設值;改為其他值(含 500 以上)者,`kind` 不變.

上表之例外:在 `attach` 後註冊之 `onPreResponse` 換成之新串流,以及在 `attach` 前註冊之 `onPreResponse` 以 `takeover` 換成之串流,不受關卡監看(前者把原串流重新包裝成新回覆者仍受監看).

- 中途出錯者,`kind` 與紀錄同上表;但 HTTP/2 之串流仍正常結束,請求端可能把不完整之內容當成完整.
- 沒送完就被關閉者記為 `aborted`、499,兩種協定之請求端都可能當成完整.
- 出錯之例外為 Boom 而其狀態碼恰等於 `disconnectStatusCode` 者,記為 `aborted`.

## 失敗回覆之形狀

內建形狀,`err` 為 `msg`,`code` 為 `kind`;`genFail` 給了非空之 `data` 時另有 `data`:

```json
{ "err": "unauthorized", "code": "unauthorized" }
```

已有既定形狀之套件以 `opt.toReply` 改寫:

```txt
toReply({ kind, status, msg, can, data }) => 純物件
```

- `can` 為路由要求之權限名稱,只在 `can` 不通過時有值,其餘為 `''`;`data` 為 `genFail` 所給者,其餘為 `{}`.
- 必須同步回傳純物件.只決定本體,不能改狀態碼與標頭,也收不到 `req` 與原始錯誤.
- 拋錯、回傳 Promise 或其他型別、無法序列化時,改用內建形狀,並記一筆,`reasonCode` 為 `toReplyFailed`.
- 內容型別一律為 `application/json; charset=utf-8`.前端以 HTTP 狀態碼判斷成敗.

## 紀錄

- 每筆之標籤為 `[<tag>] request failed`,摘要為 `{ kind, reason, reasonCode, status, route }`,有例外時另有 `errType`、`errCode`.`route` 為方法與路由樣板,不含實際網址;未知路徑為 `(no route)`.
- `reason` 為供人閱讀之說明,`reasonCode` 為其固定代碼;程式要分辨原因者比對 `reasonCode`,各代碼見下表.
- 沒有 `funLog` 時,只把屬於伺服器端之問題以 `console.error` 輸出摘要,不含例外文字.`logDetail: true` 時有例外者改為輸出 `{ kind, reason, reasonCode, status, route, err }`,`err` 為例外本身,權杖已遮罩.
- 給了 `funLog` 時全部失敗都交給它,主控台不輸出;`detail` 為遮罩後之例外,沒有例外者為 `undefined`.
- 狀態碼為 4xx 之例外,`detail` 只有 `name`、`message`、`code` 與呼叫位置:hapi 會在這類例外上附加請求之內容(cookie、網址、本體等),故其餘屬性不交出.`genFail` 之 `cause` 不在此限.任何例外之 `data` 為 hapi 之請求物件或回覆物件者(由其可取得整個請求),亦只交出此四項.
- 逾 `options.timeout.server`、因請求本體之後還有不合語法之內容而回 400,或請求端離開之後,處理函數、`pre` 等路由函數(含 `ext` 與 `failAction`)才拋出之例外另記一筆,`reasonCode` 為 `thrownLate`;已送出之結果不變.`verify`、`can` 與路由自己之 `check` 之函數於這三種情形所拋出者不記錄;`options.validate` 之驗證函數(不含 `failAction`)於回覆已交出後所拋出者不記錄,HTTP/1.1 之請求端離開後所拋出者另記一筆.請求端離開後才逾 `options.timeout.server` 者不是例外,只有 `aborted` 一筆.
- 關卡之拒絕(如 401)已記錄並交出回覆後,使用端在 `attach` 後註冊之 `onPreResponse` 又拋出例外,或加上不合法之標頭值(限 HTTP/1.1),使其送不出者,另有一筆 `sendFailed`.
- `opt.verify` 模式下關卡不知道哪些字串是秘密,只以通用樣式遮罩,故 `verify` 與 `cause` 之錯誤文字不應含憑證.
- `usePublic: true` 與 `external: true` 於 `attach` 時各印出一行警告;給了 `funLog` 時改交給它,引數為 `(警告文字, { reasonCode })`,`reasonCode` 依序為 `noVerification`、`externalOnly`.
- `gate.log(kind, err)` 所記者,標籤為 `[<tag>] task failed`,摘要為 `{ kind }`,有例外時另有 `errType`、`errCode`;不論有無 `funLog` 都記錄.
- 存取紀錄由使用端以 `server.events.on('response', (req) => …gate.resultOf(req)…)` 自行記錄(見第二個範例).此時 `req.response.source` 已是序列化後之字串.

`reasonCode` 之各值:

| `reasonCode` | 意義 |
|---|---|
| `notAllowed` | Host 或 Origin 不在允許清單 |
| `noPath`、`badPath` | 請求目標不含路徑;預檢之路徑無法解碼 |
| `hapiRefused` | Host 之格式不合,由 hapi 拒絕 |
| `undeclared`、`routeRefused` | 路由沒有宣告;路由已被 `gate.route` 拒絕(外部模式) |
| `noToken`、`wrongToken` | 沒帶權杖;權杖與 `opt.token` 不符 |
| `verifyFalse`、`verifyThrew`、`verifyTimeout`、`verifyBadValue` | `verify` 回傳 `false`;拋錯或 reject;逾時;回傳其他值 |
| `canFalse`、`canThrew`、`canTimeout`、`canBadValue` | `can` 之結果,同上 |
| `checkFalse`、`checkThrew`、`checkTimeout`、`checkBadValue` | 路由自己之 `check` 之結果,同上 |
| `checkReply` | 路由自己之 `check` 以 `{ reply }` 回覆 |
| `badHeaders` | 串流路由之標頭不合(411、413、415) |
| `gateThrew` | 關卡自己之檢查拋錯 |
| `thrown`、`thrownLate` | 路由函數拋錯,或由 hapi 拒絕(如 404、413、`validate` 不通過);請求結束後才拋錯 |
| `genFail` | 以 `gate.genFail` 建立之失敗 |
| `serverTimeout` | 逾 `options.timeout.server` |
| `bodyNotReceived` | 本體沒有在時限內收完 |
| `notSerializable`、`streamEnded` | 回覆無法序列化;回覆之串流於交出時已結束 |
| `streamClosed`、`notSent`、`connectionEnded` | 回覆之串流提早關閉;回覆送不出;請求端於回覆送完前離開 |
| `toReplyFailed`、`dataNotSerializable` | `toReply` 之結果不能用;`genFail` 之 `data` 無法序列化 |

## 以實際路由對照權限表

採用本套件者宜備一支測試:取得伺服器實際註冊之路由,對照寫死在測試內之權限表,再以沒有權杖之請求逐條呼叫非公開路由.`assert` 與 `http` 為 Node 之內建模組.

```js
//example: d6
let checkRoutes = async ({ gate, uri, expected }) => {
    let name = (r) => `${r.method} ${r.path}${r.vhost === '' ? '' : ` ${r.vhost}`}`
    let rows = gate.table()

    //多一條、少一條、宣告改變都失敗
    assert.deepStrictEqual(Object.fromEntries(rows.map((r) => [name(r), r.gate])), expected)

    //逐條以未授權者呼叫, 皆須被拒
    for (let r of rows.filter((v) => ![null, 'public', 'selfGuarded'].includes(v.gate))) {
        let path = r.path.replace(/\{\w+\??(?:\*(\d*))?\}/g, (m, n) => Array(Number(n) || 1).fill('x').join('/'))
        let headers = r.vhost === '' ? {} : { host: r.vhost.split(',')[0] }
        let res = await new Promise((resolve, reject) => {
            http.request(uri + path, { method: r.method === '*' ? 'GET' : r.method, headers }, resolve).on('error', reject).end()
        })
        res.resume()
        assert.strictEqual(res.statusCode, 401, name(r))
    }
}
```

- 有 `{ can }` 之路由,另以已登入而沒有該權限者呼叫一次,斷言 403.
- 宣告 `{ check: 函數 }` 之路由,`expected` 填同一個函數.該函數以 401 以外之狀態碼回覆不通過者,由上列迴圈排除該路由,另斷言其回覆之本體與處理函數未執行.
- 設有 `allowedHosts` 者,執行此測試時清單須含 `uri` 之主機與各路由之 `vhost`,否則得到之 403 為 `badHost`,不是 401.
- `selfGuarded` 之路由由註冊它的套件自己測試.外部模式下 `gate` 為 `null` 者是別人之路由,只列入對照而不呼叫.
- 套件允許不設驗證時,以有設驗證之設定執行.

## 界限

1. WebSocket 與 `server.listener` 上之監聽器不受保護.HTTP 語法錯誤由 Node 直接回 400.請求本體之後還有不合語法之內容者,回 400 而服務照常;請求帶 `connection: close` 而尚未回覆者,以此 400 作為該請求之回覆,為關卡之回覆形狀,`kind` 為 `badRequest`,連線於回覆後關閉;保持連線者,該請求照常回覆.
2. 使用端自己之 `server.ext` 不受關卡控制:在 `attach` 前註冊之 `onRequest` 或 `onPreAuth` 若自行 `takeover`,會先於關卡回覆;在 `attach` 後註冊之 `onRequest` 以串流回覆,而該串流送到一半出錯或提早關閉者,連線中斷且為 `sendFailed`(交出時已結束者為 500 `badResponse`;請求端自行離開者為 `aborted`,沒有紀錄);`onPreResponse` 拋出之 Boom 以 hapi 之形狀送出,訊息原樣.在 `attach` 前註冊之 `onPreResponse` 以 `takeover` 或拋出 Boom 接手者,先於關卡之出口:關卡不記錄原例外,`resultOf` 之 `kind` 為 `''`、`status` 為實際送出者;以 `takeover` 換成之串流送到一半出錯者,為 `sendFailed`.在 `attach` 後註冊之 `onPreResponse` 晚於關卡之出口:自行換成之回覆不論狀態碼都不算失敗,拋出例外而成為 5xx,或換成之串流送到一半出錯者,為 `sendFailed`;換成之串流於送出之前即出錯者,請求可能沒有回覆,請自行監聽其 `error`.自行以 `raw.res` 回覆而回傳 `h.abandon` 或 `h.close` 者,不論在 `attach` 之前或之後註冊都不算失敗,`status` 為 0;請求端於該函數返回前離開而回覆尚未送完者為 `aborted`(HTTP/1.1 之回覆已全部交給作業系統者視為已送完).返回之後才離開者關卡不再觀察,`kind` 為空字串、沒有紀錄,由使用端自己監聽.`aborted` 之判斷只適用於以 `raw.res` 之 `write`、`end` 送出者,不含 `raw.res.stream.respondWithFile`:以它送檔而請求端中途離開者,`kind` 亦為空字串.伺服器設定 `routes.validate` 內之驗證函數由 hapi 直接執行,拋出非 `Error` 之值或已凍結之例外時,hapi 會使行程出現未處理之 rejection;`server.rules` 與物件形式處理函數之 `defaults` 所給之驗證函數亦同.寫在路由之 `options.validate` 者沒有此問題.
3. 外部模式只管關卡自己之路由.該伺服器之 404、預檢、其他路由、Host 格式不合之 400、比對路由之前即因語法錯誤而回之 400 都是原樣;只有請求目標不含路徑者不屬任何路由,由關卡回 400.其 404 於收下整個本體之後才送出;要於收取之前即回覆者,由該伺服器之宿主掛上 `genExtMiss`.
4. `selfGuarded` 之路由由註冊它的套件自行負責,關卡只查來源.自行處理串流本體之 `selfGuarded` 路由請設 `payload.parse: false`.關卡不監看其回覆之串流:於送出之前即出錯者,請求可能沒有回覆.同一個串流不可經由兩份不同安裝之本套件交出.
5. 一個伺服器只能有一個自建之關卡;要與其他關卡並存者,作法見〈兩種掛載模式〉所列第 3 種原因.
6. 同步之 `verify`、`can` 或路由自己之 `check` 執行中無法中斷,時限對其無效.逾時後,非同步者仍會在背景跑完.
7. 永不完成之處理函數須由路由之 `options.timeout.server` 結束;關卡不另設時限.HTTP/2 之處理函數開始讀取本體後永不完成者,回覆照常送出,`response` 事件則可能不觸發(沒有關卡之 hapi 亦同).
8. multipart 至多 1000 項(hapi 預設);JSON 之元素數只受 `maxBytes` 間接限制.
9. 不驗證之服務(`usePublic`)仍會解析到 `maxBytes` 為止.
10. HTTP/2 之本體逾時回原本之失敗(如 408、404)後關閉該串流,不是中斷連線;其他失敗之回覆送完而請求端仍未結束請求者亦同;`output: 'file'` 之路由則沒有回覆,直接關閉串流.`HEAD` 除外:失敗照常送出,串流則要到請求端關閉或監聽器之 `setTimeout` 到期才結束(見第 21 點).HTTP/2 請求端不帶 `content-length` 送空本體到串流路由時,可能得到 411.
11. 已送出標頭後才發生之失敗無法改為固定回覆.標頭值不合法(500,限 HTTP/1.1)與範圍請求不合(416)之本體為 hapi 之固定文字,不經 `toReply`;416 之 `resultOf` 之 `kind` 為 `''`,也沒有紀錄.不需要範圍請求者,於路由之 `options` 或伺服器之 `routes` 設 `response: { ranges: false }`:一律回覆完整內容,不再有 206 與 416.
12. `server.inject()` 之 `res.result` 為 JSON 字串而不是物件;測試請用 `JSON.parse(res.payload)`.
13. 紀錄不限流.伺服器端錯誤可被請求端反覆觸發時,紀錄量由使用端之 `funLog` 控制.
14. `allowedHosts` 比對的是本服務收到之 Host.前面之代理改寫 Host 時須填改寫後之值,且 `'self'` 會因 Origin 仍為外部網域而不相符,此時改列實際來源.
15. hapi 以 Host 標頭之原文區分大小寫比對 `vhost`,請寫小寫(瀏覽器送出者為小寫).只差大小寫者為兩條不同之路由,`selfGuarded` 亦分別看待.
16. HTTP/1.1 之請求端不等回覆即送出下一個請求(管線化)時,後一請求之本體逾時會中斷同一連線,前一請求未送完之回覆亦隨之中斷.後一請求之回覆串流若在輪到它送出之前就失敗,連線則不會中斷:請求端會把已收到之部分當成完整之回覆,自帶 `content-length` 者還會把下一個回覆之內容併入,只有紀錄與 `resultOf` 為 `sendFailed`(沒有關卡之 hapi 亦同).
17. 請求端於未知路徑或預檢之本體未收完時離開者,只有 `resultOf` 為 `aborted`,不交給 `funLog`.
18. 使用端於 hapi 讀本體之前就自行設定 `req.payload` 者(如於 `verify` 或 `server.ext('onRequest')` 內),hapi 不解析而把本體收下丟棄,仍受本體時限約束.到期而未收完者:HTTP/1.1 中斷連線;HTTP/2 停止接收並照樣執行處理函數,請求端可能得到 200.
19. hapi 以另一個串流取代回覆時會關閉原串流,故在 `onPreResponse` 或 `onPostHandler` 內以 `原串流.pipe(轉換串流)` 取代回覆者,請求會懸置到請求端離開(沒有關卡之 hapi 亦同).請改在處理函數內轉換,並使轉換串流轉接原串流之 `error` 與 `close`:以 `node:stream` 之 `pipeline(原串流, 轉換串流, () => {})` 相接即可,它回傳轉換串流.只用 `pipe` 者不會轉接,原串流提早關閉時同樣懸置,出錯時則成為沒有人處理之 `error` 事件.在 `attach` 後註冊之 `onPreResponse` 內讀完或關閉原串流後再以其他內容取代者,亦請移到處理函數內:取代之前原串流若出錯或提早關閉,關卡即中斷連線,使用端準備之備用回覆不會送出.在 `attach` 前註冊者沒有此限制,備用回覆照常送出.
20. 於 hapi 解析本體之前(驗證方案之 `authenticate`,或在 `attach` 後註冊之 `onPreAuth`)自行讀取 `req.raw.req` 者,受本體時限約束(含串流路由):此時分辨不出是使用端在讀取,還是 hapi 在收下丟棄,逾時即停止接收.請移到 `onPostAuth` 或其後(非串流路由此時可直接用 `req.payload`).須留在原處者,串流路由與 `payload.timeout` 設為 `false` 之路由改以 `data` 事件讀取(不用 `for await` 與 `readable` 事件)即不受限;其餘路由兩種讀法都受限,須調高 `payload.timeout`.
21. `method` 為 `'GET'` 或 `'*'` 之路由收到帶本體之 `GET`、`HEAD` 時,hapi 不讀取也不丟棄該本體,故不受本體時限約束:沒有人讀取者照常回覆;由使用端自行讀取 `req.raw.req` 者,請求端停住時由 `options.timeout.server` 結束(兩種協定皆為 503 `unavailable`).沒有設定者,HTTP/1.1 由 Node 監聽器之 `requestTimeout` 結束(預設 5 分鐘,回 400);HTTP/2 沒有預設之時限,`options.timeout.socket` 對它亦不起作用,須設定 `options.timeout.server` 或監聽器自己之 `setTimeout`(計算整條連線之閒置時間,同一連線上有其他請求在收送時不會到期).HTTP/2 之 `HEAD` 不同:`options.timeout.server` 只送出 503,串流與 `response` 事件要到請求端關閉才結束,須由監聽器之 `setTimeout` 結束;本體未收完而沒有人讀取者亦同,回覆照常送出而串流仍留著(沒有關卡之 hapi 亦同).

## Breaking changes

晚於 1.0.8 之版本:

| 情況 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| `@hapi/hapi` 之版本 | 21 | 21.4.15 以上之 21 版 | 升級 `@hapi/hapi`.接收本體途中出錯之處置改由 hapi 負責 |
| 寫錯 `gate` 時 `gate.route` 與 `gate.check` 之訊息 | `must be 'public', 'login' or { can: a non-empty string }` | `must be 'public', 'login', { can: a non-empty string } or { check: a function }` | 比對整句者改寫該句 |
| `gate.table()` 與 `resultOf` 之 `gate` | 沒有 `{ check }` | 宣告 `{ check }` 之路由為 `{ check: 函數 }` | 沒有用此宣告者不必改.逐條列舉 `gate` 之值者補上此種 |

晚於 1.0.5 之版本:

| 情況 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| 伺服器之 `routes.ext` 所設之 `onCredentials`、`onPostAuth`、`onPreHandler`、`onPostHandler`,於關卡之路由拋錯、reject,或回傳 `Error`、`h.continue` 以外之 Symbol | 依 hapi 之處理,不一定為失敗 | 與寫在路由之 `options.ext` 者相同:500 `handlerError`,記錄一筆 | 不必改.要自行接手回覆者,改寫為 `server.ext` |
| `server.rules` 或物件形式處理函數之 `defaults` 給 `ext` 之上列四個擴充點 | 由 hapi 直接執行 | `gate.route` 拋出 `route: invalid server: server.rules and the defaults of a handler must not give ext, use options.ext or server.ext`,並列出路由 | 改寫在路由之 `options.ext` 或 `server.ext` |
| 上一列所給之擴充點,伺服器之 `routes.ext` 亦有設定 | 執行 `server.rules` 或 `defaults` 所給者 | 執行伺服器之 `routes.ext` 所設者 | 同上一列 |
| 紀錄之摘要(`funLog` 之 `safe` 與主控台) | `{ kind, reason, status, route }`;`attach` 之警告為 `{}` | 多一個 `reasonCode`;`attach` 之警告為 `{ reasonCode }` | 比對整個摘要物件者補上該鍵;以 `reason` 之文字分辨原因者宜改用 `reasonCode` |
| `logDetail: true` 而沒有 `funLog` 時主控台之第二個引數 | 例外本身 | `{ kind, reason, reasonCode, status, route, err }`,例外在 `err` | 攔截主控台輸出者改讀 `err` |
| 自建伺服器之 `routes.cors` 設 `credentials: true`,允許之來源請求未知路徑 | 只有 `access-control-allow-origin` | 另有 `access-control-allow-credentials`、`access-control-expose-headers` | 不必改 |

1.0.5:

| 情況 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| `pre` 或 `ext` 之項目不是純物件(如類別之實例),而其函數拋錯、reject,或回傳 `Error`、`h.continue` 以外之 Symbol | 依 hapi 之處理,不一定為失敗 | 與純物件相同:依〈失敗表〉回覆(一般例外為 500 `handlerError`)並記錄一筆;除 `ext.onPostHandler` 外,處理函數不執行.`pre` 之 `failAction` 為 `'ignore'`、`'log'` 者除外:依 hapi 之定義照常執行處理函數,沒有失敗回覆,也不記錄 | 不必改.原以 `pre` 之 `failAction` 拋錯而仍要執行處理函數者,改為回傳要放入 `req.pre` 之值 |
| `pre` 之 `failAction` 回傳 `h.continue` | 500,本體為 hapi 之形狀,沒有紀錄,`resultOf` 之 `kind` 為 `''` | 500 `handlerError`,本體為關卡之形狀,記錄一筆 | 要執行處理函數者,改為回傳要放入 `req.pre` 之值 |
| `createServGate` 之 `opt.funLog`、`opt.logDetail` | getter 讀兩次;在 `Object.prototype` 上者亦採用 | 各讀一次;只採用 `opt` 自己之鍵 | 直接寫在 `opt` 內 |

## 版本說明

- 晚於 1.0.8:行為之改變見〈Breaking changes〉;路由之 `gate` 可宣告 `{ check: 函數 }`;新增可單獨使用之 `genExtMiss`、`isNoPath`、`holdStream`.
- 晚於 1.0.5:行為之改變見〈Breaking changes〉;新增 `gate.check`、`gate.log`、`opt.nameExternal`、`opt.nameSelfGuarded` 與紀錄之 `reasonCode`;`allowedOrigins` 可列自訂協定之來源;逐條呼叫 `gate.route` 時關卡不再每次走訪既有之全部路由;〈失敗表〉補上不理會失敗之設定.
- 1.0.5:行為之改變見〈Breaking changes〉;〈路由之宣告〉〈兩種掛載模式〉〈其餘成員〉〈失敗表〉〈界限〉第 1 點之說明改為與實際之狀態碼相符.
- 1.0.2:請求本體之後還有不合語法之內容者,回 400 而服務照常;例外之 `connection` 標頭恰為 `close` 者,回覆保留之(限 HTTP/1.1);處理函數、`pre` 等所給之物件連是否為串流都無法判斷者(讀取其 `pipe` 或 `then` 即拋錯),回 500 而 `kind` 為 `handlerError`;本體時限到期而已中斷連線之請求恆只記 `bodyTimeout` 一筆,`resultOf` 亦同;在 `attach` 後註冊之 `onRequest` 以串流回覆,而該串流送到一半出錯或提早關閉者,為 `sendFailed`;`verify`、`can` 回傳之 Promise 自帶 `Symbol.toStringTag` 者照常等候.

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-serv-gate/global.html#createServGate).
