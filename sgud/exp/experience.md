# 經驗

供後續嘗試、執行、判斷之經驗.規則見 `sgud/rule/rulebook.md`,現況見 `sgud/state/state.md`.

## 一、hapi 之行為(2026-12-23,`@hapi/hapi` 21.4.14 實測或讀碼)

升版後先核對本節,再改程式.

### 1.1 例外與未處理之 rejection

- hapi 接住使用端函數之例外後會直接改寫該物件(加上 `isBoom`、`output` 等).不能改寫者(已凍結、唯讀之 `data` 等)與假造之 Boom(有 `isBoom` 而沒有完整之 `output`)使 hapi 於自己之 catch 內拋錯,結果是未處理之 rejection 加上請求懸置.純 hapi(不經本套件)亦然.
- `options.validate` 之函數更寬鬆:拋字串、`null`、`undefined`,或例外之 `details` 不是 `[{ path: [] }]` 者(有些用戶端程式庫之例外 `details` 是字串)都會如此.
- `options.response.schema` 之函數拋 `TypeError`、`RangeError`、`AssertionError` 等時,hapi 之 `failAction: 'error'` 把它原樣拋出,再被當成系統錯誤而成為未處理之 rejection.改由函數形式之 `failAction` 拋出則不會.
- **`pre` 之 `failAction` 為函數而自己拋錯時,hapi 不理會該例外,照樣執行處理函數**.若以 `pre` 做額外檢查,等於放行.故本套件改由關卡直接回覆.
- 對照用之探測:逐一把上述例外交給沒有關卡之 hapi 伺服器,記未處理之 rejection 數與請求是否逾時,即可得知哪些位置受影響.

### 1.2 路由表與擴充點

- `server.table()` 回傳之路由沒有頂層 `vhost`,只在 `settings.vhost`;有多個 vhost 之路由會重複列出.
- hapi 以 Host 標頭之原文區分大小寫比對 `vhost`,不先轉小寫:寫成大寫之 `vhost` 仍可被送出同樣大寫之用戶端比對到.瀏覽器與多數用戶端送出小寫,故請寫小寫;比對路由是否相同時不可忽略大小寫.
- `server.table()` 之列與 `req.route` 是不同之路由物件,但共用同一 `settings` 物件.
- 請求行為完整網址時,hapi 以網址內之主機填 `req.info.host`、`req.info.hostname` 並比對 `vhost`,不看 Host 標頭.
- 路由層 `ext` 之 `this` 由該 ext 自己之 `options.bind` 決定,不是路由之 `bind`.
- `ext.onCredentials` 只在路由有 `auth` 策略時執行.
- `initialize()` 之後不可再加 `onPreStart`.
- `response` 事件早於 `onPostResponse`,故 `resultOf` 須當場計算.
- hapi 之 `route` 事件於 `server.route()` 內逐條同步觸發,事件內可再註冊路由並取得剛註冊者之 `settings`:「本次呼叫期間新增之路由」不等於「本次給的定義」.
- `route` 事件所給之物件即 `server.table()` 之列,可用來收集本次註冊者而不必比對全表;某個監聽拋錯時,其餘監聽仍會執行完,之後才由 `server.route()` 拋出(2026-12-29).
- 一條路由之設定依序合併伺服器之 `routes`、物件形式處理函數之 `defaults`、外掛之 `bind` 與 `files`、`server.rules`、路由之 `options`,陣列整個取代(2026-12-29).`ext` 之函數於路由建立當下即複製,註冊後改寫 `route.settings.ext` 無效;`validate` 與 `failAction` 則於每個請求讀取.`server.rules` 之處理函數存在非公開之成員,註冊之前沒有公開途徑得知它會給什麼.
- `server.rules` 與 `defaults` 可給 `pre`、`ext`、`validate`,不可給 `handler`;伺服器之 `routes` 可給 `ext`、`validate`,不可給 `pre` 與 `handler`(2026-12-29 實測).
- 外掛內註冊之路由,路徑為 `prefix` 加上原路徑(原路徑為 `/` 者只剩 `prefix`);外掛之 `vhost` 取代路由自己之 `vhost`.兩者由 `server.realm.modifiers.route` 取得.
- 預檢走 hapi 自己之特殊路由,其處理函數另行比對實際路由;路徑無法解碼時於該處拋出一般錯誤而成為 500,其他方法則為 400.預檢只經過 `onRequest` 與 `onPreResponse`.
- 擴充點以 `takeover` 返回者,同一擴充點內排在後面之函數不再執行(`onPreResponse` 亦同).
- 於 `onRequest` 就被拒絕者,`req.route` 是 hapi 之未知路徑路由(`/{p*}`),不是實際對應之路由.
- `server.ext('onRequest')` 於伺服器啟動後加入者亦有效:hapi 於每個請求當下讀取該擴充點之函數.
- `req.path` 不一定以斜線開頭:請求目標不含路徑者為空字串,`server.inject` 給此種網址者為 `null`(`req.raw.req.url` 亦是);HTTP/2 之 `:scheme` 不是 http 或 https 時,Node 不檢查 `:path` 之形式,`req.path` 可為非空而不是路徑之文字.關卡一律回 400(規則 R10).網址不能解析者,`req.url` 為 `null` 而 `req.path` 為原文.

### 1.3 本體與例外(2026-12-24 補)

- Host 之 400 發生於任何 `onRequest` 之前;網址不合、路徑參數解碼失敗、`query.parser` 拋錯之 400 都在其後.`query.parser` 沒有查詢字串時也會被呼叫.
- hapi 開始丟棄本體時對原始請求掛 `'readable'` 監聽,正常讀取為 `'data'`;兩者可由 `newListener` 事件分辨.
- 型別 hapi 不認得而路由沒有 `payload.allow` 者,415 要收完整個本體後才判定;`allow` 不合與未開 multipart 之 415 於讀取前判定,進入丟棄.
- `output: 'file'` 之讀取沒有 hapi 自己之時限(`payload.timeout` 不起作用).
- 4xx 例外上附有請求內容之屬性(逐一實測):cookie 不合為 `header`、`states`、`failed`、`data`;網址不合為 `input`;本體為 `raw`、`data`、`mime`;`failAction` 為函數之驗證錯誤為 `_original`、`details`、`message`、`output`;使用端之 Boom 為 `data`.
- 例外之 `stack` 於首次讀取時才產生,其首行取當時之 `message`;先改 `message` 再讀 `stack` 者,兩者一致.
- 本體收完後請求端離開者,hapi 等處理函數完成後直接結束,不執行 `onPreResponse`,但仍發 `response` 事件與 `onPostResponse`;處理函數其後拋出之例外沒有人記錄.
- `response.failAction` 之執行不受 `options.timeout.server` 限制.
- 回覆標頭送出後才成為 Boom 之 `req.response` 有兩種:送出中出錯者 hapi 先換上例外,其後連線才關閉;處理函數自行以 `raw.res` 送出一部分、請求端離開後才拋錯者,連線先關閉.分辨方式為於 `raw.res` 之 `close` 當下記下 `req.response`.HTTP/2 之 `HEAD` 於請求端離開時,`raw.res` 不發出 `close`,須聽 `raw.res.stream`.
- 本體收完後請求端離開,而處理函數其後才逾 `options.timeout.server` 者(限 HTTP/1.1 有本體之請求),hapi 把 `req.response` 換成 503 之 Boom 後直接結束,不經過 `onPreResponse`;於 `onPostResponse` 看 `isBoom` 時,須與處理函數所拋之例外分辨.
- `req.mime` 於讀本體之階段結束後才有值,可據以分辨是路由在讀本體還是 hapi 在丟棄;賦值處與升版時之複查見規則 R9.不可用 `req.payload` 分辨:它是使用端會改寫之欄位.
- `info.responded` 只在回覆送完時設定,`info.completed` 於送完或連線中斷時皆設定;兩者相比即知請求端是否在回覆送完前離開.
- 請求端離開或 `options.timeout.server` 到期後,hapi 之流程不立即停止:仍在等候之擴充點完成後,其回傳值照樣成為 `req.response`;回覆正在送出時亦然.故此時不可回傳新回覆.
- `req.active()` 於請求端離開後即為 `false`,早於 hapi 把回覆換成離開之 Boom;`server.inject` 恆為 `true`.
- 串流路由之讀取方式決定原始請求上之監聽種類:`on('data')` 掛 `'data'`,`for await` 掛 `'readable'`,後者與 hapi 丟棄本體相同,只看監聽種類分不出來.
- hapi 對 `output: 'stream'` 之路由交出之 `req.payload`(`parse` 為真、假、`'gunzip'`,有無壓縮,HTTP/1.1 與 HTTP/2 逐一實測,兩協定相同):一般為原始請求本身(`req.raw.req`),空本體亦是;有 `req.events.on('peek')` 者為另一個串流;解壓者為解壓串流(本套件已先以 415 拒絕);已開啟 multipart 而 `parse` 為真者為收完後之一般物件.
- hapi 對 `GET`、`HEAD` 不讀取也不丟棄本體(路由之 `method` 為 `'GET'` 或 `'*'` 時,請求可能帶著本體進入處理流程;`GET` 之路由亦處理 `HEAD`,且 hapi 不接受其 `options.payload`),`req.mime` 恆為 `null`.使用端自行讀取而請求端停住者,兩種協定皆由 `options.timeout.server` 結束(HTTP/2 之 `HEAD` 除外,見 1.4 節);HTTP/1.1 另有 `options.timeout.socket` 與監聽器之 `requestTimeout`(預設 300000 毫秒,回 400),HTTP/2 之 `options.timeout.socket` 不起作用,監聽器之 `timeout` 預設為 0.
- 回覆交出後 hapi 才得到之例外仍會取代 `req.response`:HTTP/2 之 503 已送完而請求端沒有送完本體時,其後逾 `payload.timeout` 之 408 即是.判斷「回覆送到一半出錯」不可只看目前之回覆是 Boom 且標頭已送出,須另看 `info.responded`.
- hapi 送出中出錯與請求端離開後使用端函數才拋錯,於 `response` 事件時可以完全相同:目前之回覆為 Boom、標頭已送出、`info.responded` 為 0.後者見於使用端函數自行以 `raw.res` 送出一部分而請求端離開者(處理函數與 `pre` 只限 HTTP/1.1 有本體之請求;`onPreResponse` 不限).兩者只能以先後分辨:送出中出錯者,hapi 先換上例外,`raw.res` 其後才發出 `close`;請求端離開者相反.放寬送出失敗之判準前,須以此種請求驗證.
- `req.payload` 於讀本體之前已有值者(`onRequest`、`onPreAuth` 或驗證函數內所設),hapi 不解析而丟棄本體.丟棄被停止時不拋錯,流程照常進入處理函數;一般之讀取被停止時則以 408 結束.

### 1.4 HTTP/2

- 相容層之 `res.destroy()` 以 `NO_ERROR` 結束串流,請求端當成完整之回覆;要讓請求端知道沒有收完,須以錯誤碼呼叫 `res.stream.close(2)`.
- 回覆之來源串流出錯時,若於其 `'error'` 監聽內關閉 HTTP/2 串流,hapi 先看到串流關閉而當成請求端離開,原錯誤不見.故關卡自行記下該錯誤(請求狀態之 `broken`).
- `cookie` 可由請求端拆成數個標頭送出(HTTP/2 規格允許),`rawHeaders` 內為多筆,`headers.cookie` 已由 Node 以 `; ` 相接.
- 標頭值不合法時不拋錯:HTTP/1.1 之 `setHeader` 會拋錯而使 hapi 改回 500,HTTP/2 則仍為 200,含換行者該標頭沒有送出,非 ASCII 字元被改寫,含 NUL 者整個回覆送不出而請求端得到串流錯誤.
- 分辨回覆是否送完:請求端中斷時 Node 代為結束串流,`stream.writableFinished` 仍會成為 `true`,以 `stream.aborted` 分辨;HEAD 之串流一開始即為已結束(`writableFinished` 為 `true`,`finish` 早已發出),以 `headersSent` 分辨.HEAD 之請求端離開時 `raw.res` 不發 `close`,須監聽 `raw.res.stream`.
- 要讓回覆停在「已交出而沒有送完」,以大於串流視窗之本體加上不讀取之用戶端即可重現;HTTP/1.1 於 Windows 之本機連線,數十 MB 之單次寫入仍立即 `finish`,重現不了.
- 本體沒有收完者,回覆送出後串流仍留著,`response` 事件不觸發;於回覆之 `finish` 後以 `NO_ERROR` 關閉串流,沒有人讀取者並銷毀之,即觸發(規則 R9).`HEAD` 不適用:其 `finish` 早於回覆送出,503 等回覆照常送出,串流與 `response` 事件則要到請求端關閉或監聽器之 `setTimeout` 到期才結束;沒有失敗而請求端沒有送完本體者亦同,沒有關卡之 hapi 亦然(實測).

### 1.5 回覆

- 失敗回覆之內容型別實際為 `application/json; charset=utf-8`;空字串回 204 而仍帶 `text/html; charset=utf-8`.
- 回覆串流於 hapi 開始輸送前即出錯(其間有加密 cookie 或非同步之 `onPreResponse`)者,hapi 不回覆,請求懸置到請求端離開.
- 以另一回覆取代串流回覆時,hapi 關閉原串流;原串流之 `close`、`error` 此時與新回覆無關,監聽內須比對 `req.response.source` 是否仍為該串流.不可比對 `req.response` 本身:把同一串流重新包裝成新回覆者,hapi 不關閉該串流而由它繼續送出,只比對回覆物件會誤以為已換掉,出錯時不中斷.
- 承上,以 `原串流.pipe(轉換)` 作為新回覆者,原串流於取代當下即被關閉,轉換串流永不結束,沒有關卡之 hapi 亦懸置;於處理函數內轉換則沒有此問題.
- 416(`@hapi/inert`)於出口之後才產生,本體為 hapi 之固定文字,`resultOf` 之 `kind` 為空字串.
- 非串流路由對未知之 `content-encoding` 原樣放行(200),不是 415.
- `server.inject()` 之回覆只有 `finish` 事件,沒有 `close`;只在 `close` 清除計時器者會留住行程 10 秒.
- 路由層 `onPreResponse` 之後、送出標頭之前,hapi 會等 cookie 之 `autoValue` 函數.回覆之串流若在此時關閉,有本體者須中斷連線,HEAD、204、304 則照常完成;測試以 `autoValue` 內關閉串流重現,不靠計時.
- 處理函數自己中斷連線(`req.raw.res.destroy()`)並同時關閉串流時,串流之 `close` 早於 hapi 得知中斷,此時只有回覆之 `destroyed` 為 `true`,`writableEnded` 仍為 `false`.
- hapi 送出錯誤回覆前已把 `req.response` 由例外換成一般回覆物件;`response` 事件時 `isBoom` 仍為 `true` 者,只有送到一半失敗或請求端離開之請求.要測依 `isBoom` 分支之紀錄,須用送到一半出錯之串流,只拋出 4xx、5xx 走不到.
- 使用端之 `server.ext('onPreResponse')` 回傳 `h.abandon` 等 symbol 時,hapi 不再呼叫其後之擴充點;路由之函數都已外包,故路由層出口不會收到 symbol,不需另外判斷.排在出口之後者則使 `req.response` 成為 symbol.此時不論回覆有沒有送出,`info.responded` 皆為 0,與請求端離開相同:不可一律排除,亦不可一律視為離開,須看實際之回覆物件是否已送完或仍可送出(規則 R5 之 `isTaken`).
- hapi 由例外產生之回覆物件帶有 `_error`(該例外),使用端自己以 `h.response().code(500)` 建立者沒有;兩者之狀態碼相同,只能以此分辨.
- HTTP/1.1 管線化時,後一請求之回覆於輪到它之前先存於該回覆物件;此時 `raw.res.destroy()` 沒有連線可中斷,其後仍照順序送出已收到之部分.

### 1.6 回覆與處理步驟(2026-12-25)

- `response.failAction` 屬交出回覆之過程,不屬處理步驟;「回覆已開始交出」不等於「使用端函數之結果已無用」(規則 R17).
- 分辨一項結果由誰所得,以 `AsyncLocalStorage` 標明,不靠等候:與兩者之先後無關,亦不延後回覆.情境內之值會被其間建立之計時器、串流等留住,故只放空物件.
- 關卡之每一個擴充點函數,判定拒絕之前須先看回覆是否已交出.
- 出口由哪一層執行,不可只看 `req.route`,於交出之當下判定並記下.
- 以情境分辨者,須另外標明處理步驟何時結束.
- 替使用端之串流掛上 `error` 監聽,會改變其他人之判斷:Node 之 `pipe` 只在沒有其他監聽者時才銷毀目的串流,使用端函數自行讀取者則會收到被改寫之例外.故分成兩件事(規則 R18):監聽一律掛上,並補做「沒有其他監聽者即銷毀」;改寫例外只用於作為回覆之串流.
- 不採用之回覆未必是串流:`@hapi/inert` 之檔案內容不是串流,而已開啟之檔案須由 hapi 釋放,只關閉串流者會漏放.請求結束後以原本之 `_setResponse` 交還,hapi 只釋放而不採用(規則 R17).
- 自建模式於 `attach` 後註冊之 `onRequest` 自行回覆者,不經路由層之出口與 `onPostResponse`,而仍經伺服器層之 `onPreResponse`;`req.state` 為 `null`,cookie 之 `autoValue` 不執行.
- 作為回覆之串流,其監聽須自取得起即有(規則 R18).以自訂之 `content-encoding`(`server.decoder`)可由測試決定本體何時解出,不必靠大檔與延時.

### 1.7 未命中路由與本體損壞(2026-12-31 至 2027-01-02,`@hapi/hapi` 21.4.15 實測)

- 伺服器沒有任何 `cors` 設定時,`OPTIONS` 沒有內建之預檢路由,`server.match` 回 `null`,hapi 回 404;任一處設了 `cors` 之後,內建之預檢路由對全部路徑之 `OPTIONS` 命中.
- `server.match` 對不以 `/` 起首之路徑拋錯,而 hapi 自己比對時自第一個 `/` 起.路徑含無法解碼之跳脫碼者,`server.match` 亦拋錯,hapi 回 400.
- HTTP/1.1 之請求行為 `mailto:a`、`data:,a`、`abc` 者由 Node 之解析器直接回 400,到不了 hapi;HTTP/2 以 `:scheme` 為 http、https 以外之值時才送得到.
- hapi 於本體尚未收完而要回覆失敗時,先收完其餘本體才送出;故測試「本體損壞」者,損壞之後仍須送出結束之分塊,否則等不到 400.
- hapi 21.4.15 所用之 `@hapi/subtext` 已對解壓、multipart 各部分與存檔之串流掛 `error` 之監聽.逐一於記憶體內拿掉上游之各行再跑同一批案:拿掉解壓或各部分者,未捕捉之例外立即出現;拿掉存檔之兩行者,本批案仍全綠,表示該兩行之情形(收取途中寫檔失敗)沒有案.
- `output: 'file'` 遇分塊長度不合語法者,沒有關卡之 hapi 亦留下 1 個暫存檔.

## 二、測試

- 整檔之案同時失敗時先看 `afterEach`:其中一案失敗會使同檔其餘案不執行,修好後才看得到其餘之失敗.本輪因此第二輪才發現 `pre` 之 `failAction` 之問題.
- 判斷例外能否被改寫時,以 `Object.create(err)` 所得之衍生物件試寫,不更動原物件.已是 Boom 者不可用同一組欄位試寫:其 `reformat` 本來就是唯讀,會誤判為不能使用而把所有 4xx 變成 500.
- 範例之測試直接自 README 取出;範例以環境變數取權杖時,須考慮變數為空字串之情形(以空字串為鍵之 `Map.has('')` 會成立).
- 真瀏覽器之 Origin:同源之 POST 會帶;同源之一般 GET(含 `fetch`)不帶,但 ES 模組(`<script type="module">`)與網頁字型雖為同源 GET 也會帶(Chromium 實測);以 `content-security-policy: sandbox` 供應之頁面送出 `null`.
- 機械變異(`src` 全部)首輪之存活集中在五類,寫新案時一併顧到:
  - 「全部列出」之訊息只測多條而沒有測恰好一條(`length > 0` 改成 `length > 1` 測不出).
  - 只進紀錄之內容(`reason`、錯誤文字、`err`)沒有逐一斷言;每一種拒絕之原因須各有一案.
  - 邊界值只測遠離邊界者,如時限之 1 毫秒、可容許之 5 毫秒誤差、最大值.
  - 巢狀或陣列形式(`pre` 之並行群組)只測了正常之函數,沒有測其 `failAction`.
  - 外包使用端之函數時,`this`、引數、reject(不只同步拋錯)、不是函數之值原樣交回,四項須各有一案.
- **變異「被殺」也可能是測試偶發失敗**(2026-12-23):3 份複本並行時,一個可推演為等價之變異被無關之案判殺,重跑即存活.作法:把跑到後段(本套件取 8 秒以後)才被殺者,逐一以判殺它之那一案單獨重跑;不再失敗者整組測試重跑,仍存活才補案或判等價.本輪 219 個之中有 17 個單獨重跑不失敗;整組測試重跑後 14 個由另一案判殺,3 個存活(確為誤判:一個是真缺口,已補案;兩個等價).
- 上項之成因有二.其一已證實:測試以用戶端耗時之上限判斷適用哪個時限,負載高時事件迴圈延遲數百毫秒即失敗(沒有變異之基準亦失敗),已改為參考計時器(規則 R15).其二為推測:全套一次約開一千條短連線,3 份並行時本機動態埠接近用盡(16384 個中約 16145 個處於 TIME_WAIT),連線須於約 500 毫秒後重試;單獨執行全套時沒有慢連線.
- 上項第一類修完後,不並行之全套仍抓到一案(2026-12-24):本體間隔 200 毫秒分兩段送出而時限 600 毫秒,負載高時先被中斷.修第一次時只找「耗時之上限」,漏了「預期成功之結果與短時限競爭」「用戶端固定 60 毫秒後離開而請求可能還沒到」兩種寫法.盤點偶發失敗之同類時,以「哪些結果取決於兩個計時器誰先到」為判準,不以字面.另一種配置(不並行、發布包解開目錄)各跑一次確有必要:連跑六輪並行全綠時沒有出現此案.同日之變異檢查又有四個由時限案誤判為判殺,同一時刻兩份複本之耗時皆異常(各 123 秒),推測為整機停頓逾 3 秒:該組案之用戶端自訂 3 秒即放棄,已改用共用之 8 秒(通過時不多花時間).用戶端之放棄上限不要逐案自訂較短之值.
- 要查偶發失敗,先以預載模組包住 `net.Socket.prototype.connect` 記錄連線耗時,並於下一個變異開始前抄下測試報告之失敗訊息;只有「哪一案失敗」不足以判斷成因.
- Node 之 `fetch` 不理會自給之 `host` 標頭;要測 `vhost` 或 Host 者用 `http.request`.`GET other:a` 這種請求行由 Node 之解析器直接回 400,到不了 hapi.
- 斷言「紀錄不含某內容」時,以 `util.inspect(err, { showHidden: true, depth: null })` 檢查,只看 `JSON.stringify` 會漏掉不可列舉之屬性;標記字串須先在未處理之原例外上找得到,該案才有鑑別力.
- Node 對 HTTP/2 之不合法 `connection` 標頭以 `UnsupportedWarning` 警告,每個行程只印一次且經 `console.error`,會落入以攔截主控台收集之紀錄.變異檢查時,前一案失敗而留下未送完之回覆,下一案之「沒有紀錄」斷言即可能因此失敗;判讀被殺之案時看訊息內容,不只看案名.
- 要在回覆串流「已開始輸送、尚未讀完」時處置它,以 `until(() => s.readableLength === 0)` 等到已送出之部分取走,不以固定毫秒.
- `kit.one` 回傳之 `n` 是取回當下之數值;要斷言「之後也沒有執行」須由案例自己計數.
- 以失敗種類為斷言之案(400、413 等),`payload.timeout` 太短時會先得到 408(2026-12-24):解壓在另一執行緒進行,其錯誤須等事件迴圈下一輪才得知,事件迴圈停頓約 150 毫秒即可重現.本體時限之寬限太短則於回覆送完前中斷串流,只放寬前者仍會偶發失敗,兩者須一併放寬.
- 改 `_genOutlet` 時須一併跑 `api-body`(2026-12-24):判斷「標頭已送出後才出錯」時漏了「回覆已送完」一項,只有該檔之 HTTP/2 逾時案會失敗,只跑 `api-log` 與 `api-reply` 看不出.
- 變異檢查以測試摘要之通過數與失敗數判定:全機記憶體不足時測試行程會崩潰而沒有摘要,「0 個失敗」不可當成存活,須待記憶體足夠後單獨重跑(2026-12-24).
- 變異存活也用來找重複之檢查:兩處判斷擋下同一情形時,拿掉其一不會有測試轉紅,留涵蓋較廣之一處即可(已啟動之伺服器由掛入 `onPreStart` 之處判斷;例外之狀態碼範圍由 `_failOfStatus` 判斷).
- 與請求內容送達先後有關之案須用真實之連線(`rawCall` 之 `more`),`server.inject` 與記憶體內之連線之事件先後與其不同(2026-12-25).
- 要使回覆停在送出之階段,以 `autoValue` 為非同步函數之 cookie 等待測試放行;要停在出口之前,以 `attach` 前註冊之非同步 `onPreResponse`.兩者皆不靠計時(`api-early`).
- 組合表或測試要判「連線由伺服器關閉」者(2026-12-25):須於用戶端自行中斷之前取值,用戶端之 `destroy` 亦觸發 `close`,其後才取則恆真;要保持連線者自給 `Connection` 標頭,並把監聽器之 `keepAliveTimeout` 調長,使期限內之關閉只能來自回覆.
- `call2` 於串流關閉後即中斷整條連線,伺服器端之串流隨之關閉;要看伺服器端之串流是否仍留著,須自行以 `http2.connect` 維持連線到最後(2026-12-25).
- 要驗物件於請求結束後可被回收,以 `WeakRef` 加上強制回收:`v8.setFlagsFromString('--expose-gc')` 後由 `vm.runInNewContext('gc')` 取得,不需命令列旗標;以 `until` 重複回收至全部釋放(2026-12-25).
- 伺服器先關閉而用戶端其後才寫入者,用戶端可能只得 `ECONNRESET` 而讀不到已送達之回覆,屬 TCP 之行為:須分兩次送出時,第二次由伺服器端之狀態觸發,不以固定毫秒.
- 驗「使用端函數有沒有外包」不可只以拋一般例外為輸入(2026-12-28):沒有外包者 hapi 亦回 500,看不出差別.改以回傳 `h.abandon` 分辨:有外包者為 500,沒有者懸置.
- 逐一核對文件之表(2026-12-28):每列列出其所有寫法(位置 × 結果),一次在同一行程內併發送出(近 200 格約 4 秒).被指出之列以外,同一表另有四列與實際不符,皆為「一律」「其餘」等概括字所漏之例外.
- 讀取類之案只斷言「有讀完、沒有出錯」時,讀到 0 位元組亦通過(2026-12-28):改為斷言總位元組數後,才知道逾 `options.timeout.server` 之回覆送完後才讀者一律為 0(沒有關卡之 hapi 亦同).為 0 時須另有對照,否則分不出是本來就沒有內容,還是讀法寫錯.
- 於 `Object.prototype` 注入屬性以測「不讀繼承之鍵」時,屬性須可寫:唯讀者會使他處之一般賦值拋錯,該案於修正前雖會失敗,原因卻不是要測之行為(2026-12-28).修正前之失敗須逐案看訊息.
- 新舊並排要連交給 `funLog` 之例外文字一起比(2026-12-29):把外包用之匿名函數先指派給變數,它即有了名稱,而 hapi 以函數名稱組成「沒有回傳值」之訊息,紀錄因此不同;狀態碼與本體皆相同,測試也全數通過.外包函數維持匿名.
- 自行補上 hapi 於一般路由所給之標頭時,逐條對照 hapi 產生該標頭之判斷式(`lib/cors.js`),含清單為空者(2026-12-29):`exposedHeaders` 為空陣列時 hapi 不給該標頭,只看有內容之設定會送出空值.測試以同一設定之一般路由為期望值,並納入空清單.
- 「不每次掃描全表」以計次斷言(把 `server.table` 換成會計數者),不以毫秒(2026-12-29):1,000 條之差只有數十毫秒,且 hapi 自己之註冊耗時亦隨路由數增加.
- 機械變異以 `--bail` 執行,並把快而涵蓋廣之測試檔排在前面(`unit-options`、`api-routes`、`api-readme` 先,`api-log` 最後):被殺者多在數秒內結束,只有存活者跑完全部(2026-12-29).`api-early`、`api-body` 兩檔合計約 2 分,只用於與其相關之變異.
- 以上游之 `pm2resolve` 取代自寫之 `Promise.resolve(v).catch(() => {})` 時,值須於 async 函數內交回(`pm2resolve(async () => v)()`)(2027-01-01):`pm2resolve(() => v)()` 以型別標籤辨認 Promise,改了標籤者與只有 `then` 之物件都不被辨認,其拒絕無人接住.
- 證明「測試改良後才抓得到」時,植入之缺陷須小到舊測試之其他斷言也抓不到(2026-12-28):使全部串流皆為空者,舊測試另一條斷言即失敗,看不出改良有無作用;改為只使小本體為空,舊測試照過而新測試失敗,才算證明.
