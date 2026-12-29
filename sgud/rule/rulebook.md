# 規則帳本

本檔為藍圖:以規則為單位記程式碼須長成什麼樣、站點全集、盤點指令與對應測試.現況見 `sgud/state/state.md`.

- 來源:本套件之規格,上位原則為跨套件規格〈服務端之檢測原則〉(D1 至 D6)、〈輸入參數之檢測機制〉(V、K)、〈診斷輸出與遮罩〉.
- 判準用語:**已套**、**未套**(待修)、**刻意不套**(附理由).
- 盤點指令於套件根以 Git Bash 執行;`--untracked` 使尚未提交之檔也列入.

## R1 公開入口只有一個,測試接縫不公開

- 規則:`src/createServGate.mjs` 為唯一公開入口,只收一個參數;核心在 `src/_genGate.mjs`,其第二個參數 `limits`(本體時限)只供測試縮短時間.正式值只在 `src/_bodyLimits.mjs`,且已凍結.時限不得成為選項、環境變數或回傳成員.
- 盤點:`git grep --untracked -nE "genGate\(|_bodyLimits" -- src`(程式碼 3 處:`createServGate` 之匯入與呼叫,`_genGate` 之定義).
- 測試:`unit-options`(a second argument is ignored)、`api-limits`(正式值與「不能由外部給」).

## R2 檢查函數之結果恰為 true 才通過(D1)

- 規則:`opt.verify` 與 `opt.can` 只經 `src/_askCheck.mjs` 執行;判定只有一處,為 `=== true`.拋錯、reject、逾時、其他值都不通過;除 `false` 外都視為伺服器端之問題而記錄.
- 規則:等候檢查函數期間請求已結束(請求端離開,或 `options.timeout.server` 到期)而結果不是通過者,由 `stopOver` 以 `takeover` 返回,不可 `h.continue`:否則使用端排在關卡之後之 `server.ext('onPreAuth')` 會為未通過者執行.回覆已交出者交還目前之回覆,不可換成新回覆:hapi 會以它取代 `req.response`,`resultOf` 即與實際送出者不同.
- 站點:`_genGuard` 內 2 處(verify、can),已套.
- 盤點:`git grep --untracked -nE "askCheck\(" -- src`(定義 1,呼叫 2).
- 測試:`api-checks`〈the result of opt.verify〉〈the result of opt.can〉,兩者用同一組結果表.新增一種結果時兩邊會一起測到;請求已結束者見同檔〈while a check is running〉.

## R3 路由經過關卡之唯一依據是 settings 物件之身分(D2、D6)

- 規則:`gate.route` 註冊完成後,把本批新增之路由之 `settings` 物件登記於 `decls`(WeakMap,settings → 宣告);`gateOf` 只查此登記與 `selfGuarded` 清單,不看 `settings.app`、`pre` 之內容或路徑.`server.table()` 之列與 `req.route` 共用同一 `settings` 物件,而路由物件本身不同,故不可比對路由物件.
- 規則:本批新增之列由 hapi 公開之 `route` 事件取得(註冊每條時同步發出,所給者即 `server.table()` 之列),`gate.route` 不呼叫 `server.table()`:逐條註冊時,關卡之耗時不隨既有之路由數增加.監聽於註冊前掛上,註冊結束即移除,中途被 hapi 拒絕者亦同(`finally`),此時已註冊之前幾條照常登記.`selfGuarded` 之名稱存為 `Set`.**hapi 升版時須複查**:於套件根執行 `grep -nE "events\.emit\('route'" node_modules/@hapi/hapi/lib/*.js`(1 處),並跑 `api-routes`.
- 規則:已註冊而不接受之路由(R6 之 `ext`)記於 `refuseds`(WeakSet),不登記於 `decls`:hapi 沒有取消註冊之作法.自建模式因此於啟動檢查列出,啟動後才註冊者回 403;外部模式由 `_genGuard` 於第一步回 403(`routeRefused`).
- 規則:登記時不可只憑 `needPass`.使用端可於 hapi 之 `route` 事件(註冊當下同步觸發)內複製關卡之路由設定而另行註冊,其 `pre` 與關卡之路由相同,但路由層之擴充點由使用端決定.故另比對該列之方法、路徑與 `vhost` 即該條定義(`namesOf`:外掛內註冊者含外掛之 `prefix`,並以外掛之 `vhost` 取代);不符者不登記,啟動檢查即列出.
- 規則:每條定義各建一個 `needPass` 置於 `pre[0]`,供註冊後找出本批之路由;處理函數執行前,它比對請求狀態之 `passed` 是否為自己之宣告,不是只看有沒有放行.`{ can }` 於讀取時取副本並凍結.
- 規則:`vhost` 保留原大小寫(`_textVhost` 只排序與相接):hapi 以 Host 標頭之原文比對,只差大小寫者是另一條路由,不可被 `selfGuarded` 之同名項涵蓋.
- 規則:列舉伺服器之路由一律經 `listRoutes`(去除重複);`vhost` 取自 `settings.vhost`,hapi 之 Route 實例沒有頂層 `vhost`.
- 不另加規則:`method` 為 `HEAD` 者由 hapi 拒收(訊息已含方法與路徑),關卡原樣轉出;同一路徑之 `HEAD` 由 `GET` 或 `*` 之路由處理,經同一關卡.
- 站點:`_genGate` 之 `namesOf`、`gateOf`、`listRoutes`、`checkRoutes`、`table`、`route`.
- 盤點:`git grep --untracked -nE "server\.events\." -- src`(2 列:掛上與移除各 1);`git grep --untracked -nE "refuseds\." -- src`(2 列:寫入與讀取各 1).
- 盤點:`git grep --untracked -nE "decls\.|server\.table\(|\.vhost" -- src`(`decls` 之寫入只有 `route` 內 1 處;`server.table()` 之呼叫只有 `listRoutes` 內 1 處;`.vhost` 之讀取 3 處:`namesOf`、`table`、`_nameRoute`,皆經 `textVhost`).
- 規則:啟動檢查不通過者伺服器不啟動,再次呼叫 `server.start()` 亦同(hapi 拒絕).
- 測試:`api-routes`〈routes that bypass the gate〉〈selfGuarded〉〈an external server〉(外掛之 `prefix` 與 `vhost`)〈extensions that hapi adds while it registers a route〉、a server whose start is refused…、registering routes one by one…、`api-checks`〈the gate itself throws〉.

## R4 驗證之前不碰本體(D3)

- 規則:Host、Origin、verify、can 與串流路由之標頭檢查都在 `onPreAuth`(早於 hapi 讀本體);關卡之程式不讀 `req.payload`.
- 盤點:`git grep --untracked -nE "\.payload\b" -- src`(7 列,其中 1 列為 `_genBodyTimer` 之說明文字,其餘為設定 `settings.payload`、`options.payload` 與例外之驗證結果;程式碼內沒有 `req.payload`).
- 測試:`api-body`〈the body is not read before the gate〉.

## R5 唯一之失敗出口(D5)

- 規則:失敗之本體只由 `src/_genReply.mjs` 產生;關卡自己之拒絕一律經 `deny`,例外一律經 `replyError`.固定訊息只在 `src/_failKinds.mjs`;只有 `clientError` 用 Node 之標準文字.例外之文字、標頭與本體不送出(標頭只留 `retry-after`、`allow`).
- 規則:例外之 `connection` 標頭恰為 `close` 者,HTTP/1.1 之回覆保留之,使連線隨回覆關閉;HTTP/2 不帶.只在 `src/_keepClose.mjs` 處理,站點 2 處:`replyError` 與自建模式之 `onPreResponse` 交出 `released` 時.盤點:`git grep --untracked -nE "keepClose\(" -- src`(定義 1,呼叫 2).
- 失敗之回覆產生後才發生之事不改寫已送出之內容:請求已結束(`_isOver`)而使用端函數才拋錯者,由 `reportLate` 只記錄;`stopError` 此時回傳空回覆,hapi 不會送出.本體收完後請求端才離開者,hapi 不執行 `onPreResponse`,故 `stopError` 另看 `req.active()`.
- 出口之後之結果由 `lateKind` 依序判定,順序不可更動:串流出錯(`broken`)恆為 `sendFailed`;其次為請求端離開(`isLeft`,`disconnectStatusCode` 可設為 500 以上,只看狀態碼會與送出失敗混淆);最後才是其他送出失敗.
- `isLeft` 為「已通過驗證,回覆沒有送完(`isUnsent`:`req.info.completed` 大於 0 而 `responded` 為 0),且不是下列兩種結束」:請求端在回覆送完前離開.
  - 送出失敗:已經過出口而目前之回覆為 500 以上之 Boom,或為標頭已送出後才得到之任何 Boom(`isCut`,不論是否經過出口:在 `attach` 前註冊之 `onPreResponse` 可以 `takeover` 換成別的串流).
  - 使用端自行接手(`isTaken`):目前之回覆為 symbol(`onPreResponse` 回傳 `h.abandon`、`h.close`),且連線仍在(仍可送出)或其回覆確已送完.hapi 對 symbol 不設 `responded`,故須看實際送出之物件:HTTP/1.1 為 `raw.res`,HTTP/2 為 `raw.res.stream`,兩者皆看 `writableFinished` 與 `headersSent`(HEAD 之 HTTP/2 串流一開始即為已結束,只能以後者分辨);HTTP/2 另看 `aborted`(請求端離開時 Node 代為結束串流,`writableFinished` 亦為 `true`).與註冊於 `attach` 之前或之後無關,故不看 `released`.
- 判斷 `isLeft` 時不可比對目前之回覆是否為出口所交出者:使用端排在出口之後之 `onPreResponse` 可換掉回覆,而在此期間離開者仍是離開.此時狀態碼是回覆者的,亦不可據以判斷.
- 其他送出失敗之判準為三項皆成立:已放行或已經過出口(別人之路由與 `selfGuarded` 者不判)、目前之回覆不是出口所交出者而為經過出口之 500 以上或屬 `isCut`、且由例外產生(`isBoom`,或 hapi 送出例外時新回覆所帶之 `_error`).少了末項,使用端之 `onPreResponse` 自行換成之 5xx 會被當成送出失敗.
- `isCut` 為「目前之回覆為 Boom,標頭已送出,回覆沒有送完,且該 Boom 不是連線關閉之後才得到」(關閉當下之回覆記於 `closedWith`,由 `_genGuard` 於放行時監聽;HTTP/2 須聽 `raw.res.stream`,`HEAD` 之 `raw.res` 於請求端離開時不發出 `close`).末項分辨兩種先後:送出中出錯者 hapi 先換上例外,其後連線才關閉;處理函數或 `pre` 自行以 `raw.res` 送出一部分、請求端離開後才拋錯者相反,屬離開.標頭送出後才以 4xx 之 Boom 出錯者(如轉送上游之 404),該 4xx 沒有送出,`resultOf` 之 `status` 記為 500,例外之 `detail` 依 R11 重建.不可省略「沒有送完」:失敗回覆送完後,hapi 才得到之例外(如本體逾 `payload.timeout` 之 408)亦會取代 `req.response`,少了此項即把原 `kind` 改成 `sendFailed`.
- 每個請求恰一筆紀錄,例外有兩種:請求結束後使用端函數才拋出之例外另記一筆(`reportLate`);關卡之拒絕已記錄並交出回覆後,使用端在 `attach` 後註冊之 `onPreResponse` 又使其送不出者,另有一筆 `sendFailed`(兩筆分別為拒絕之原因與送出失敗之例外).由出口交出之失敗回覆沒有後者:出口以 `takeover` 返回,其後之函數不執行.請求端離開後 `options.timeout.server` 才到期者,hapi 會把 `req.response` 換成 503 之 Boom:它不是例外,由 `isTimeUp` 排除.`isTimeUp` 以請求結束之時刻計,不以當下:使用端之 `onPostResponse` 可能使紀錄延後.
- `sendFailed` 之紀錄處有兩種,同一請求只走其一:經過路由層者,由 `onPostResponse` 之 `afterSend` 記錄(`watchStream` 已記者以 `kind` 排除);自建模式於比對路由之前即以串流回覆者(使用端在 `attach` 後註冊之 `onRequest`)由 `watchOnly` 監看而於出錯當下記錄(`watchStream` 之 `hasLate` 為否),並把請求狀態之 `kind` 設為 `sendFailed`:此種請求通常不執行路由層之擴充點,惟交出之後仍可能比對到關卡之路由,`afterSend` 據此略過.不可一律改為當下記錄:經過路由層者之紀錄會早於 `response` 事件,且例外尚未經 hapi 補上欄位.`watchOnly` 只用於這一種:別人之路由、`selfGuarded` 者與關卡已拒絕者不經過它.
- 本體時限到期而已記錄並中斷者(請求狀態之 `isExpired`),其後才到出口者直接放行:不再記錄,不改 `kind`,`resultOf` 之 `status` 與該筆紀錄相同.由出口記錄之 408(HTTP/2 停止接收者)不設此旗標.
- 已記下出錯者(`broken`)其後之 `close` 不再處理:以 `emit` 出錯後才關閉者沒有 `errored`,只看後者會另記一筆提早關閉.
- 回覆串流之 `error` 與 `close` 監聽都先經 `isIdle`:內容已讀完、回覆已結束、請求已結束、不送本體,或回覆已換成別的串流者不處理.
- 是否已換掉,比對目前回覆之 `source` 是不是本串流,不可比對回覆物件:使用端可把同一串流重新包裝成新回覆,此時仍由它送出,出錯或提早關閉仍須中斷.是否送本體亦取目前回覆之狀態碼:重新包裝者可改為 204、304.
- 預檢之路徑無法解碼者由 `_isBadPreflight` 判斷而回 `badRequest`:須確實解碼失敗,不可只憑狀態碼,否則使用端擴充點之錯誤會被當成請求端之錯誤.
- 被關卡拒絕之來源不得得到 CORS 標頭:自建模式之失敗回覆,路由不是 `gate.route` 所註冊者,於 `_genReply` 把 `req.info.cors` 設為不相符,使伺服器層之 `routes.cors` 不起作用.
- 盤點:`git grep --untracked -nE "h\.response\(|\.takeover\(" -- src`(6 列:`_genReply` 2 列,`_genOutlet` 之 `deny` 與 `stopError` 各 1 列,`_genGuard` 之 `stopOver` 2 列);`git grep --untracked -nE "[^a-zA-Z]deny\(" -- src`(13 處).
- 測試:`api-handler`、`api-reply`、`api-body`〈failures of the body…〉;各案以標記字串斷言例外文字不出現於回覆與預設紀錄;離開與換掉回覆之各種組合見 `api-log`〈a client that leaves while the handler runs〉〈an own onPreResponse that answers by itself and returns h.abandon or h.close〉、`api-reply`〈failures after the reply is made〉;標頭送出後以 4xx 之 Boom 出錯者見 `api-reply`〈streams〉;比對路由之前以串流回覆者見 `api-early`〈a stream given as the reply by an own onRequest registered after attach〉;本體時限到期後才到出口者見 `api-body`(reached while an own onPreResponse is still running);失敗回覆送完後才得到例外者見 `api-body`(the limit of the body reached while a failure is being sent).

## R6 hapi 會執行之使用端函數都要外包

- 規則:使用端函數不可未經外包就交給 hapi.外包後,其任何結果皆能得到回覆,所拋之例外皆先經 `_toHapiError`.
- 規則:hapi 組成一條路由之設定時,依序合併伺服器之 `routes`、物件形式處理函數之 `defaults`、`server.rules`(各層外掛)、路由之 `options`,後者優先,陣列整個取代.故函數不只來自路由之 `options`,逐一處置見下列第二張表;新增一種來源或 hapi 升版時須重新盤點該表.
- 規則:伺服器層之 `routes.ext` 由 `_buildRoute` 外包後併入各路由之 `ext`(hapi 於建立伺服器時即複製其函數,事後改寫 `server.settings` 無效);路由自己之同名擴充點整個取代之,值為 `undefined` 者視為未給,皆與 hapi 相同.不改寫 `server.settings`:不屬關卡之路由仍執行原函數.
- 規則:註冊時才併入之 `ext`(`server.rules`、`defaults`)無法外包,註冊後由 `_hasOuterExt` 找出(函數不在 `_guardRouteFun` 之 `isGuarded` 名單內者),依 R3 不接受該路由並拋錯.hapi 自己之錯誤優先拋出.
- 規則:`pre` 與 `ext` 之項目以 hapi 之判準辨認(`_buildRoute` 之 `isItem`:物件而非陣列),逐鍵取出後另組純物件並外包.不可以 `isPlainObj` 辨認:hapi 照收類別之實例,亦讀取原型上之鍵,其函數即沒有外包.型別不合者(如 `ext.onPreHandler` 直接給函數)原樣交出,由 hapi 拒絕.
- 規則:`pre` 之 `failAction` 回傳 `h.continue` 亦為失敗(`_guardRouteFun` 之 `noContinue`);其餘位置之 `h.continue` 照 hapi 之定義.
- 規則:`_guardRouteFun` 於交還 hapi 之前先讀一次回傳值之 `pipe`,拋錯者視同函數拋錯;只讀此鍵,其他鍵拋錯者之結果維持 hapi 原本之行為.

| 使用端函數 | 外包 | 狀態 |
|---|---|---|
| `handler`(函數形式)、`pre` 之 `method`、`ext.onCredentials`、`onPostAuth`、`onPreHandler`、`onPostHandler` | `_guardRouteFun` | 已套 |
| `pre` 之 `failAction`(函數形式);hapi 不理會它拋出之例外而照樣執行處理函數,故失敗時不拋出,改由出口之 `stopError` 直接回覆 | `_guardRouteFun` 之第二個參數,與 `noContinue` | 已套 |
| `validate.failAction`(路由或伺服器預設) | `_guardRouteFun` | 已套 |
| `response.failAction`;未給或 `'error'` 者換成 `throwResponse`(hapi 之 `'error'` 會使 `response.schema` 拋出之 TypeError 等成為未處理之 rejection) | `_guardRouteFun`、`_toHapiError` | 已套 |
| `validate` 之 `headers`、`params`、`query`、`payload`、`state` 為函數者;例外為輸入不合(400),Boom 依其狀態碼 | `_guardInputFun` | 已套 |
| `opt.verify`、`opt.can` | `_askCheck` | 已套 |
| `opt.toReply` | `_genReply` 內 try/catch | 已套 |
| `opt.funLog` | wsemi 之 `getDiag` | 已套 |
| 物件形式之 `handler`、驗證規則物件(如 Joi) | 無 | 刻意不套:由 hapi 之外掛或驗證套件負責 |
| 伺服器層 `routes.validate`、`server.rules`、`defaults` 之 `headers`、`params`、`query`、`payload`、`state` 驗證函數,與使用端自己之 `server.ext` | 無 | 刻意不套:不是經 `gate.route` 給的,屬使用端之伺服器設定;關卡若於路由明給伺服器層之驗證函數,會蓋掉 `server.rules` 所給者(README〈界限〉) |

各來源之函數(欄為來源,格為處置):

| 設定 | 路由之 `options` | 伺服器之 `routes` | `server.rules`、處理函數之 `defaults` |
|---|---|---|---|
| `ext.onCredentials`、`onPostAuth`、`onPreHandler`、`onPostHandler` | 外包 | 外包 | 不接受:`gate.route` 拋錯;伺服器之 `routes.ext` 已設同一擴充點者由其取代而不執行 |
| `ext.onPreAuth`、`onPreResponse`、`onPostResponse` | `gate.route` 拒絕(保留給關卡) | `gate.attach` 拒絕 | 由關卡之函數取代,不執行 |
| `pre` | 外包 | hapi 不收 | 由關卡之 `pre` 取代,不執行 |
| `validate.failAction`、`response.failAction` | 外包 | 外包 | 由關卡之設定取代,不執行 |
| `state.failAction`、`payload.failAction` 為函數者 | `gate.route` 拒絕 | 改為 `'error'`,不執行 | 由關卡之設定取代,不執行 |
| `validate` 之驗證函數 | 外包 | 刻意不套 | 刻意不套 |
| `handler` | 外包(函數形式) | hapi 不收 | hapi 不收 |

- 新增一種可由路由給之函數時,須在上列第一張表加一列並於 `api-handler`〈errors that hapi alone can not handle〉之 `places` 加一列.
- 盤點:`git grep --untracked -nE "guardRouteFun\(|guardInputFun\(|toHapiError\(" -- src`(14 列);`git grep --untracked -nE "hasOuterExt\(" -- src`(定義 1,呼叫 1).
- 盤點:`git grep --untracked -nE "isPlainObj\(" -- src`(12 處:`_readRouteDefs` 6、`_readAttachArgs` 3、`_genReply`、`_readGateOpt` 各 1 皆用於不合即拒收或略過整個物件;`_buildRoute` 1 處判斷伺服器層之 `cors`,不含函數).以它決定「要不要外包」者須為 0 處.
- 測試:`api-handler`〈errors that hapi alone can not handle〉(18 種例外 × 15 個位置,另有 reject 與回傳兩種交出方式;無法讀取 `pipe` 之物件 × 可回傳物件之 9 個位置)、〈errors of pre, ext and failAction〉(項目之三種形式 × 各位置;要有回傳 `h.abandon` 之案:只拋一般例外者,沒有外包亦得到 500,測不出)、〈extensions that the server gives to all routes by routes.ext〉(4 個擴充點 × 兩種掛載方式 × 各種結果)、`api-routes`〈extensions that hapi adds while it registers a route〉.

## R7 訊息固定,不含輸入值(V20)

- 規則:拋出之訊息只含位置、規定與固定文字,不含輸入值與被接住之例外文字.
- **例外(規格第 11 節及第 2.4、3 節已裁示)**:`gate.route` 與啟動檢查之訊息帶路由之方法、路徑與 vhost,因為要讓人找得到是哪一條;這些值取自套件自己之定義,不是請求內容.
- `named` 會轉送 `err.message`,只用於包本套件自己之讀取函數,所包者皆為固定訊息.`_toHapiError` 沿用例外之文字,只給使用端自己之 `failAction` 讀取,不送出.
- `_toSafeError` 讀取 `message` 只供紀錄(R11),不送出.
- 啟動檢查之訊息以 `attach:` 起首,並寫明設定所屬之函數(`opt.selfGuarded` 與 `opt.external` 屬 `gate.attach`):它於 `server.start()` 時才拋出,只寫鍵名者找不到要改哪裡.
- `attach` 與啟動檢查之訊息所列之選項名稱可由 `opt.nameExternal`、`opt.nameSelfGuarded` 換成包裝套件自己之名稱(`_genGate` 之 `toNames`):只置換程式常數之部分,路由名稱於置換之後才接上;未給者逐字不變.`opt.nameVerify` 只用於 `usePublic` 之訊息,作法不變.
- 盤點:`git grep --untracked -nE "err\.message" -- src`(3 處,即上列三者).
- 測試:`unit-options`〈strict keys〉、`api-routes`〈declarations〉.

## R8 選項只讀一次,安全類選項嚴格

- 規則:選項只由 `src/_readGateOpt.mjs` 讀取,之後一律用讀取結果;關係到誰能進來者(`token`、`verify`、`can`、`usePublic`、`tokenHeader`、`allowedHosts`、`allowedOrigins`)無效即拋錯,其餘(含 `nameVerify`、`nameExternal`、`nameSelfGuarded`)改用預設.未知鍵拋錯.陣列取副本.
- 規則:只檢查而不註冊之 `gate.check` 與 `gate.route` 共用 `_genGate` 之 `readDefs`,不得另寫檢查;`attach` 之前沒有伺服器,只略過取決於伺服器設定之 `routes.json.escape` 一項.`server.rules` 與處理函數之 `defaults` 所給之 `ext` 於註冊時才查得出,`gate.check` 恆不檢查(README〈其餘成員〉寫明).
- 交給 wsemi `getDiag` 者為讀取結果 `{ funLog, logDetail }`,不可為 `opt`:它自行讀取所收物件之各鍵(含原型上者),直接給 `opt` 即讀第二次.盤點:`git grep --untracked -nE "getDiag\(" -- src`(1 處).
- `attach` 之參數由 `_readAttachArgs`、路由定義由 `_readRouteDefs`(RULES 表)讀取,做法相同.
- `createServGate` 與 `attach` 之未知鍵都以 `_hasUnknownKey` 判斷而拋錯;`genFail` 之第四引數只取 `data` 與 `cause`,其他鍵忽略(刻意不套:它在處理失敗時才呼叫,拋錯會蓋掉原本之失敗).
- `allowedHosts` 各項經 `_normHost`(`new URL`)取主機名稱,解析不出者無效;Host 標頭之 IPv6 於 `_parseHost` 以同一函數正規化,兩邊才比得上.
- 盤點:`git grep --untracked -nE "getOptReader\(" -- src`(3 處);`git grep --untracked -nE "hasUnknownKey\(" -- src`(定義 1,呼叫 2).
- 測試:`unit-options`(each key is read once:全部之鍵)、`api-log`(funLog and logDetail are taken only from the own keys of opt)、`api-source`(changing the given arrays later has no effect).

## R9 收本體有時限,且計時器一定清除

- 規則:時限只由 `src/_genBodyTimer.mjs` 設定與清除.清除之時機為處理函數執行前(`needPass`)、回覆之 `finish` 與 `close`.`server.inject` 之回覆沒有 `close` 事件,故兩者都要.
- 起算點是 hapi 開始碰本體之時,不是通過驗證之時:對原始請求掛 `newListener`,見到 `'data'`(開始讀取)或 `'readable'`(開始丟棄)才設計時器.串流路由與 `payload.timeout: false` 之路由只在 `'readable'` 時設,因為未被拒絕之本體不限時.
- 見到 `'readable'` 時,本體是否已交給路由由 `startRoute` 判斷,兩項成立其一即是:`needPass` 已執行(請求狀態之 `handed`),或 `req.mime` 為文字.只看前者,會中斷於 `onPostAuth`、`onPreHandler` 以 `for await` 讀取之路由;不可改看 `req.payload`(有沒有值,或是不是原始請求):使用端可於任何時候改寫它,於讀本體之前先設者沒有時限,於取出原串流後改寫者則被誤為丟棄本體.
- `req.mime` 之依據(`@hapi/hapi` 21.4.14 讀碼):它是 hapi 之公開屬性,建立請求時為 `null`,只在讀本體之階段結束時填入——解析成功後為內容型別;解析失敗者先丟棄完剩下之本體才填(`content-length` 即過大者填入 `undefined`);使用端先設 `req.payload` 而由 hapi 丟棄者不填.**hapi 升版時須複查**:於套件根執行 `grep -nE "\.mime = " node_modules/@hapi/hapi/lib/request.js node_modules/@hapi/hapi/lib/route.js`(3 處:`request.js` 之初值,`route.js` 之成功與失敗各 1),並確認失敗者仍在丟棄完成之後.
- `GET`、`HEAD` 不設時限(`startRoute` 開頭返回):hapi 對兩者不讀取也不丟棄本體,`req.mime` 恆為 `null`,無法以上一項分辨;帶本體而有人讀取者只會是 `method` 為 `'GET'` 或 `'*'` 之路由內之使用端函數,由 `options.timeout.server` 與監聽器之時限負責.**hapi 升版時須複查**:於套件根執行 `grep -nA6 "^internals.payload = " node_modules/@hapi/hapi/lib/route.js`,起首須仍為 `get`、`head` 即返回.
- 刻意不套:hapi 解析本體之前(驗證方案之 `authenticate`、使用端排在關卡之後之 `onPreAuth`)由使用端自行讀取原始請求者,與 hapi 之丟棄沒有公開屬性可分辨,仍受時限約束;改法見 README〈界限〉.
- 特殊路由(未知路徑、預檢)之時限於 `onRequest` 開始計.到期時路由尚未比對(`req.params` 為 `null`)者重新起算;已比對到特殊路由者中斷;比對到一般路由者不處理,由上一項負責.
- 毫秒數一律 `Math.min(ms, 2147483647)`:超過者 Node 會改為 1 毫秒.
- 到期之處置:HTTP/1.1 中斷連線;HTTP/2 而 hapi 正在丟棄本體者,停止接收使 hapi 送出原本之失敗,送完以 `NO_ERROR` 關閉串流;其餘 HTTP/2 以 `CANCEL` 關閉串流.每個請求只記一筆:回覆已交出(`released`)者,到期時只中斷而不記錄、不改 `kind`;到期時已記錄者,其後之出口不再記錄(`isExpired`,見 R5).
- HTTP/2 之失敗回覆而本體尚未收完者,由 `_genReply` 之 `endStream` 於送完後以 `NO_ERROR` 關閉串流,不分是否由時限觸發;原始請求沒有人讀取(沒有 `data` 與 `readable` 之監聽)者另予銷毀,使每個請求皆有 `response` 事件.有人讀取者不可銷毀,否則使用端函數之讀取會出錯而多一筆紀錄.有沒有人讀取,於處理步驟結束後才判斷(`_keepReply` 之 `afterSteps`;同一請求經兩個關卡者由外層執行):處理函數可能較晚才開始讀.處理函數永不結束者不判斷,`response` 事件可能不觸發(已知限制,沒有關卡之 hapi 亦同),載於 README〈界限〉第 7 點.`HEAD` 刻意不套:其串流一開始即為已結束,`finish` 早於回覆送出,上述兩種送完才關閉之作法皆不起作用;失敗照常送出,串流要到請求端關閉或監聽器之 `setTimeout` 到期才結束(沒有關卡之 hapi 亦同),載於 README〈界限〉第 10、21 點.
- 盤點:`git grep --untracked -nE "setTimeout|clearTimeout" -- src`(呼叫各 1 處,另 1 處為說明文字);`git grep --untracked -nE "stream\.(close|destroy)\(|raw\.destroy\(|req\.destroy\(" -- src`(8 處:`_genBodyTimer` 4、`_genOutlet` 2、`_genReply` 2).
- 測試:`api-body`〈limits of receiving the body〉、`api-limits`;`endStream` 見 `api-body`〈HTTP/2〉(a failure closes the stream…、〈options.timeout.server is reached while the handler of a stream route has not read the whole body〉、its own listeners still read the body).

## R10 來源只由一處判定

- 規則:Host 與 Origin 只由 `src/_judgeSource.mjs` 判定.自建模式於 `onRequest` 與路由層各查一次,外部模式只在路由層查;出口另以它決定未知路徑之失敗回覆可否帶 CORS 標頭.
- 請求目標不含路徑者(`_isNoPath`)不屬任何路由,於 `onRequest` 即以 `badRequest` 回 400,不交給 hapi 比對路由.自建模式排在來源判定之後、特殊路由之時限起算之前;外部模式另掛一個 `onRequest`,只看此事與 R17,其餘請求原樣通過.同一伺服器有多個關卡者由第一個回覆,同一擴充點其後之函數不再執行,故不會重複回覆或重複記錄.
- `http`、`https` 等網址只有主機名稱者,`req.path` 為 `/`,依一般路徑處理.`_isNoPath` 之判準為 `req.path` 不是非空字串,或網址可解析而 `req.path` 不含斜線:HTTP/2 之 `:scheme` 不是 http 或 https 時,`:path` 可為沒有主機名稱之網址,其 `req.path` 為非空而不是路徑.網址不能解析者(`req.url` 為 `null`)由 hapi 回 400,外部模式須維持其原本之形狀.
- 請求行為完整網址而主機與 Host 不同者一律拒絕(`_isOtherTarget`):hapi 以網址內之主機比對 `vhost`,不看 Host 標頭.
- hapi 因 Host 而回之 400 改為 `badHost`,只限沒有到過關卡 `onRequest` 者(請求狀態之 `entered`);到過者之 400 與 Host 無關.
- 自訂協定之來源(如 `app://main`)由 `_isAppOrigin` 檢查寫法(網址規則對它不定義來源,`URL.origin` 為字串 `'null'`),請求之 Origin 須與所列者逐字相符.Origin 為 `null` 者只有 `'*'` 才通過:`'null'` 不是可列之值,會送出 `null` 之 `file:`、`blob:`、`data:`、`about:`、`javascript:` 亦不可列.`'self'` 只適用於 http 與 https(`_judgeSource` 之 `isOrigin`),`'self'` 本身不得與 Origin 之文字比對.
- 特殊路由(未知路徑、被拒之預檢)之失敗回覆,允許之來源才帶 CORS 標頭;伺服器之 `routes.cors.credentials` 成立者另帶 hapi 於一般路由所給之兩個標頭(`_genReply` 之 `setCredentials`,讀公開之 `req.server.settings`;可讀標頭之清單為空時,與 hapi 相同不給第二個).路由之 `options.cors` 不影響特殊路由.
- 路由之 CORS 只由 `_buildRoute` 之 `buildCors` 決定.外部模式未給 `allowedOrigins` 時,伺服器層有 `routes.cors` 才沿用路由之 `cors`,否則為 `false`:路由只給 `maxAge` 時,hapi 會以預設值對全部來源開放.
- 盤點:`git grep --untracked -nE "judgeSource\(" -- src`(定義 1,呼叫 3);`git grep --untracked -nE "isNoPath\(" -- src`(定義 1,呼叫 2:自建與外部各 1);`git grep --untracked -nE "isAppOrigin\(" -- src`(定義 1,呼叫 1).
- 測試:`api-source`(請求目標見〈a request target without a path〉)、`e2e-origin`(真瀏覽器送出之 Origin).

## R11 紀錄只經 report,摘要不含請求內容

- 規則:請求之失敗一律經 `src/_genReport.mjs`;`route` 用樣板不用實際網址;例外只以 `errType`、`errCode` 出現於摘要,例外交給 `detail`(經 wsemi `getDiag` 遮罩).屬請求端造成者不寫主控台.
- 規則:原因只以代碼(`reasonCode`)傳給 `report`,文字(`reason`)只在 `src/_reasons.mjs` 對照;代碼一經發布即不改名,新增者於該檔與 README〈紀錄〉之表各加一列.`attach` 之兩種警告只有代碼(`noVerification`、`externalOnly`),其文字即標籤.
- 規則:沒有 `funLog` 而 `logDetail` 為 `true` 者,主控台之第二個引數為摘要加 `err`(`getDiag` 於此只印 `detail`,故由 `_genReport` 併入摘要);有 `funLog` 者 `detail` 仍為例外本身.
- 規則:與請求無關之失敗只經 `gate.log`(`_genReport` 之 `reportTask`),與請求共用 `getDiag` 之 `funLog`、`logDetail` 與遮罩;永不拋錯,種類之格式與 `genFail` 同一判斷(`_isKind`),不合者記為 `unknown` 而不寫出所給之值.
- 規則:4xx 例外之 `detail` 一律先經 `_toSafeError` 重建,只取 `name`、`message`、`code` 與呼叫位置.採「只交出已知安全之欄位」,不逐一列舉要刪者:hapi 與其解析器會把 cookie、網址、本體之原文附在例外上,種類隨版本而異.5xx 與 `genFail` 之 `cause` 不經此處,但其 `data` 為 hapi 之請求或回覆物件者(hapi 表示離開或送出失敗之例外即是)仍由 `_genReport` 改用 `_toSafeError`:由該物件可取得整個請求.
- 盤點:`git grep --untracked -nE "console\." -- src`(0 處);`git grep --untracked -nE "toSafeError\(" -- src`(定義 1,呼叫 3:`_genOutlet` 2、`_genReport` 1);`git grep --untracked -nE "isKind\(" -- src`(定義 1,呼叫 2);`git grep --untracked -nE "reason: " -- src`(1 處,在 `_genReport`).
- 測試:`api-log`(every refusal by the gate has its own kind, reason, code…)〈gate.log: a failure that belongs to no request〉、`api-readme`(代碼與 README 之表相同)、`api-log`〈the content of the request in an error of 4xx is not given to funLog〉(每一種附加屬性一案,另含 5xx 而 `data` 為 hapi 物件者)、`unit-safeError`.

## R12 不依賴平台

- 規則:`src` 只用 Node 內建之 `async_hooks`(R17)、`crypto`、`http`(HTTP/2 之錯誤碼寫成常數,不匯入 `http2`);不讀寫檔案、不起子行程、不組路徑、不讀環境變數.
- 盤點:`git grep --untracked -nE "from '(fs|path|os|child_process|process|url)'|process\.|win32" -- src`(1 處,為 JSDoc 之範例文字).

## R13 dist 只有一個檔,且兩種載入方式皆可用

- 規則:`toolg/gDistRollup.mjs` 只建 `createServGate.mjs`,以 `hookNameDist` 定名為 `w-serv-gate`(即 `package.json` 之 `main`);用到之 Node 內建模組須同列於 `globals` 與 `external`.
- 盤點:`git grep --untracked -hoE "from '[a-z_]+'" -- src | sort -u`,須與該檔之 `external` 相同.
- 測試:`unit-dist`.

## R14 範例只有 README 一份

- 規則:可執行之範例以 `//example: <名稱>` 起首,測試自 README 取出執行;測試與文件內不得另存一份.
- 規則:README 各表與說明所寫之特殊情形(哪一種請求得到哪一個狀態碼),於 `api-readme`〈what the tables say about the special cases…〉同一案內核對原句與實跑之結果.改寫該句者須一併核對該案;新增特殊情形者加一案.
- 測試:`api-readme`(ex1、ex2、ex3、ex4、d6,與上項).

## R15 測試之守門

- 規則:對真實之 `Hapi.server()` 執行,只聽 `127.0.0.1`,埠由系統配發;伺服器一律由 `test/tools/gateKit.mjs` 之 `useKit` 建立,案末關閉並斷言沒有未處理之 rejection、沒有連到本機以外;請求目標不含路徑之案另以子行程執行(`test/tools/targetServer.mjs`),案末結束該行程.瀏覽器以啟動參數使本機以外之名稱解析失敗.
- 規則:測試本身不等待正式之 10 秒與 60 秒;由 `LIMITS` 縮短,正式值另由 `api-limits` 斷言.
- 規則:斷言不得取決於「幾毫秒內完成」.要判斷適用哪一個時限,於請求開始時設定同長之參考計時器,看記錄當下已到期者(`api-body` 之 `ruler`);要測「之後才完成」者,由測試於收到回覆後放行,不以較長之 `sleep` 代替;等待正向結果用 `until`.固定之 `sleep` 只用於確認「沒有發生」.
- 規則:預期成功之結果不得與縮短後之時限競爭.本體分段送出而預期收到回覆者,該案之時限放寬為 5000 毫秒;預期為某一種失敗(如 400、413)者亦同,否則較短之 `payload.timeout` 先到期而得 408,較短之寬限則於回覆送完前中斷串流;用戶端中途離開之時點依伺服器端狀態觸發(`call` 之 `leave`),不以毫秒數;斷言伺服器端紀錄(`results`、`logs`)之前,先以 `until` 等其筆數.
- 規則:斷言不可放在可能一次都不執行之處:寫在 `for await`、`data` 監聽或條件式內者,須另斷言總量(讀到之位元組數、執行之格數)或對每一格都斷言.預期讀到 0 位元組者,另有同一讀法讀得到全部之對照.
- 盤點:`git grep --untracked -nE "\.ms\b" -- "test/*.test.mjs"`(1 處,為分段送出之間隔;用戶端耗時不作斷言).
- 盤點:`git grep --untracked -nE "\bms: [0-9]+" -- "test/*.test.mjs"`(8 處:分段送出 7 處,預期成功者之時限皆已放寬或該階段沒有短時限;等候上限 1 處,預期沒有回覆).
- 盤點:`git grep --untracked -nE "Hapi\.server\(" -- test`(gateKit 與 targetServer 各 1 處,其餘為對照用或刻意測無效參數者,須自行關閉).

## R16 權杖標頭重複者視為沒有權杖

- 規則:權杖只由 `src/_readToken.mjs` 讀取.同一標頭出現兩次以上者視為沒有權杖,不取其一.唯一例外為 HTTP/2 之 `cookie`:該協定准許請求端拆成數個標頭並要求接回,故取 Node 已以 `; ` 接回之值;HTTP/1.1 之 `cookie` 不在此例.
- 盤點:`git grep --untracked -nE "countHeader\(|isRepeated\(" -- src`(4 列:`countHeader` 定義 1、呼叫 2[`_judgeSource` 之 Host 與 `_readToken`],`isRepeated` 呼叫 1).
- 測試:`api-checks`〈reading the token〉(HTTP/2 拆成 1、2、3 個者通過;HTTP/1.1 兩個者與其他標頭兩個者拒絕).

## R17 已交出之回覆不再更換

- 規則:請求本體之後還有不合語法之內容者,回 400 而服務照常.
- 規則:回覆交出之後,處理步驟(讀本體、驗證、`pre`、擴充點、處理函數等)之結果一律不採用:內容為串流者當場以其公開之 `destroy` 關閉;不論內容為何,皆於請求結束後以原本之 `_setResponse` 交還 hapi,此時 hapi 只執行該回覆之 `close`(如 `@hapi/inert` 之檔案,與使用端以 `generateResponse` 所給者)而不採用;為例外者依 R5 以 `reportLate` 另記一筆;`resultOf` 為已交出之回覆.
- 規則:只在 `src/_keepReply.mjs` 處理,由 `_genGate` 於 `onRequest` 掛上:自建模式為全部請求(含 `selfGuarded` 與未知路徑),外部模式只限關卡自己之路由(比對路由之後才判斷),其他路由維持 hapi 原本之行為.
- 規則:一項結果是否為處理步驟所得,以 `AsyncLocalStorage` 分辨(`isLate`),不可只看回覆是否已交出.交出回覆之過程(`onPreResponse`、`response.failAction`、送出)不屬處理步驟,其結果照常採用.
- 規則:非同步情境內只放每個請求一個之空物件(標記),以 `WeakMap` 由請求對到標記;不可放請求或其他由其可取得請求之物件.同一請求經兩個關卡者沿用同一標記.
- 規則:結果為目前之回覆本身(`stopOver` 交還者)者,不可關閉.
- 規則:處理步驟結束後,`_setResponse` 恢復原本之作用(`isRunning`),使 R5 之 `sendFailed` 照常判定.
- 規則:`_isOver` 含 `isLate`.
- 規則:關卡之拒絕與已交出之回覆只取其一,紀錄只有一筆:自建模式之 `onRequest` 遇 `req.response` 不為 `null` 即返回;`deny` 以 `isLate` 判斷;自建模式之 `onPreResponse` 遇已拒絕者交出該拒絕(`released`).
- 規則:是否於比對路由之前即已交出(`isEarly`),於交出回覆之當下判定,不可於其後以 `req.route` 推斷.成立者由自建模式之伺服器層出口處理;不成立者依其路由處理:關卡之路由由路由層之出口處理,`selfGuarded` 之回覆與紀錄由註冊它的套件決定,使用端自己之 `onPreResponse` 照常執行.
- 使用之 hapi 非公開者只有下列六項,不得再增加.**hapi 升版時須複查**:於套件根執行 `grep -nE "_lifecycle\(|_reply\(|_setResponse\(|_isReplied|_error\b|'_special'" node_modules/@hapi/hapi/lib/*.js`(現行依據為 `@hapi/hapi` 21.4.14),並確認 `_setResponse` 於 `info.completed` 大於 0 時仍只釋放所給之回覆;另跑 `api-early`,其〈what is used of hapi〉於成員改名、移除或 `src` 多用一個時失敗.
  - 請求物件之 `_lifecycle`、`_reply`、`_setResponse`、`_isReplied`:只在 `_keepReply`,沒有前三者時不作用.
  - 回覆物件之 `_error`:只在 `_genOutlet`(R5 之 `isThrown`).
  - 特殊路由之 `method` 值 `'_special'`:只在 `_isSpecial`.
- R2 之 `stopOver` 與 R5 之 `isCut` 對同一情形之判斷保留:本規則因 hapi 之成員改變而不作用時仍須成立.
- 不增加等候:出口與本規則皆不讓出事件迴圈.
- 盤點:`git grep --untracked -nE "keepReply\(|isLate\(|AsyncLocalStorage\(" -- src`(7 列:`AsyncLocalStorage` 1,`keepReply` 定義 1、呼叫 2[自建與外部各 1],`isLate` 呼叫 3[`_keepReply`、`_isOver`、`_genOutlet` 各 1]);`git grep --untracked -nE "isEarly\(" -- src`(2 列:皆在 `_genGate` 之 `onPreResponse`);`git grep --untracked -nE "\._(lifecycle|reply|setResponse|isReplied)" -- src`(只在 `_keepReply`);`git grep --untracked -nE "\._error|'_special'" -- src`(3 列:`_genOutlet` 2,`_isSpecial` 1);`git grep --untracked -nE "closeStream\(|afterSteps\(" -- src`(4 列:`_holdStream` 1、`_keepReply` 2、`_genReply` 1).
- 測試:`api-early`;不採用之回覆皆釋放見同檔〈streams given by the steps〉與 a value of the handler that hapi has to close…,標記不留住請求見〈what a request is kept by〉,交出之當下判定見〈options.timeout.server is reached before the steps begin〉.

## R18 作為回覆之串流恆有 error 之監聽

- 規則:由 hapi 讀完本體之路由,接收本體之各串流(含解壓者)自接上起即有 `error` 之監聽,只在 `src/_holdBody.mjs` 掛上.只用 Node 串流之公開介面(包裝原始請求之 `pipe`),於 hapi 讀本體之前呼叫:關卡之路由於放行時(`_genGuard`),`selfGuarded` 之路由於自建模式之 `onPreAuth`(`_genGate`).
- 規則:使用端函數所給之串流(回傳值、以串流為內容之回覆、各擴充點以 `takeover` 交出者)自取得起即有 `error` 之監聽,只在 `src/_holdStream.mjs` 掛上,同一串流只掛一次.站點 3 處:路由之函數於 `_guardRouteFun`(含 `pre` 之值),其餘於 `_keepReply` 之 `_setResponse` 與 `_reply`.
- 規則:交給 hapi 作為回覆之串流,交給各監聽之 `error` 值另先經 `_toHapiError`(改寫該串流之 `emit`,同一串流只改寫一次),只在 `_keepReply` 之兩處(`holdStream` 之第二個參數).`_guardRouteFun` 只掛監聽:`pre` 之值等由使用端函數自行讀取者不是回覆,其例外須為原物件,與沒有關卡時相同.
- 規則:`error` 發生時除本套件之監聽外沒有其他監聽者(含只執行一次者),由本套件銷毀該串流,使出口得以判為 `badResponse`;銷毀時所拋之例外不理會.有其他監聽者時不銷毀,由該監聽者處置.
- 規則:每個串流只掛一個監聽,為最先執行者:其他監聽可能於執行時自行移除(只執行一次者,與在其內 `off` 者),故須於最先判斷有沒有其他監聽.該串流之 `listenerCount('error')` 不計入本套件之監聽(`hideLook`):Node 之 `pipe` 於其監聽移除自己後,以監聽數為 0 判斷沒有其他人處置而自行銷毀串流.
- 規則:中斷與紀錄仍由 `_genOutlet` 之 `watchStream` 負責(R5),紀錄之例外取串流之 `errored`.
- 刻意不套:串流路由與 `GET`、`HEAD` 之本體,其接收者為使用端自己之串流,`error` 須由使用端得知;`selfGuarded` 之路由自行以 `output: 'stream'` 接收本體者,由註冊它的套件負責(README〈界限〉第 4 點);外部模式之其他路由,以及使用端自己之 `onRequest` 自行回覆而不經關卡者(在 `attach` 前註冊者,與外部模式),維持 hapi 原本之行為.
- 盤點:`git grep --untracked -nE "holdBody\(" -- src`(定義 1,呼叫 2);`git grep --untracked -nE "holdStream\(" -- src`(定義 1,呼叫 3).
- 測試:`api-early`〈the streams that receive the body〉〈streams given by the steps〉、`api-reply`〈streams〉(各種 `error` 之值;由處理函數自行讀取者;〈a stream whose error is passed on by emit before the reply is sent〉).

## 改動範圍與測試檔

| 改動 | 測試檔 |
|---|---|
| `_readGateOpt`、`_readAttachArgs`、`_hasUnknownKey`、`_genFailMaker`、`_isKind` | `unit-options`、`api-log`(`funLog`、`logDetail`、`gate.log`) |
| `_readRouteDefs`、`_buildRoute`、`_hasOuterExt`、`_nameRoute`、`_textVhost`、`_genGate` | `api-routes`、`api-handler` |
| `_askCheck`、`_genGuard`(權杖、`verify`、`can`、`stopOver`)、`_readToken`、`_countHeader`、`_genStateOf`、`_isOver` | `api-checks`、`api-log`、`api-early`、`api-body` |
| `_judgeSource`、`_parseHost`、`_normHost`、`_isOtherTarget`、`_isOrigin`、`_isAppOrigin`、`_isHostRefused`、`_isBadPreflight`、`_isSpecial`、`_isNoPath` | `api-source`、`unit-options`、`e2e-origin` |
| `_keepReply`、`_holdBody`、`_holdStream`、`_keepClose`、`_genGate` 之 `onRequest`、`onPreAuth` 與 `onPreResponse` | `api-early`、`api-handler`、`api-log`、`api-reply`、`api-body` |
| `_genBodyTimer`、`_judgeStreamBody`、`_bodyLimits`、`_genReply` 之 `endStream` | `api-body`、`api-limits` |
| `_guardRouteFun`、`_guardInputFun`、`_toHapiError`、`_readBoom`、`_failOfStatus`、`_failKinds` | `api-handler`、`api-reply` |
| `_genOutlet`、`_genReply` | `api-handler`、`api-reply`、`api-log`、`api-body`、`api-early` |
| `_genReport`、`_reasons`、`_toSafeError` | `api-log`、`unit-safeError`、`api-readme`(代碼表) |
| README 之範例,與各表所寫之特殊情形 | `api-readme` |
| `toolg/gDistRollup.mjs`、`src` 之匯入 | `unit-dist` |

沒有標準圖:本套件沒有畫面,`e2e-origin` 只斷言瀏覽器實際送出之 Origin 與結果.
