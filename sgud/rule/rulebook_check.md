# 規則帳本:關卡、選項與請求本體

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## R2 檢查函數之結果恰為 true 才通過(D1)

- 規則:`opt.verify`、`opt.can` 與路由之 `gate.check` 只經 `src/_askCheck.mjs` 執行;判定只有一處,為 `=== true`.拋錯、reject、逾時、其他值都不通過;除 `false` 與 `{ reply }` 外都視為伺服器端之問題而記錄.
- 規則:`{ reply }` 為不通過之一種,只有 `gate.check` 可用(`_askCheck` 之第五個參數),只在 `src/_readCheckReply.mjs` 讀取:各鍵只讀一次並當場序列化;`status` 限 200 與 400 至 599,`headers` 限 `_pickHeaders` 之清單,本體限純物件,有其他鍵者整個不採用而依失敗回覆.本體、狀態碼與標頭只取代送出之內容,`kind` 恆為 `unauthorized`,使紀錄與 `resultOf` 仍為拒絕.
- 規則:`gate` 之物件形式恰有一鍵,`can` 或 `check`:兩者並存、另有其他鍵,或 `check` 不是函數者於 `gate.route` 與 `gate.check` 即拋錯(`_readRouteDefs` 之 `readGate`).宣告 `check` 者不執行 `verify`,`usePublic` 為 `true` 時亦照常檢查;二者擇一於 `_genGuard` 之同一處決定,沒有兩者皆不執行之路徑.
- 規則:等候檢查函數期間請求已結束(請求端離開,或 `options.timeout.server` 到期)而結果不是通過者,由 `stopOver` 以 `takeover` 返回,不可 `h.continue`:否則使用端排在關卡之後之 `server.ext('onPreAuth')` 會為未通過者執行.回覆已交出者交還目前之回覆,不可換成新回覆:hapi 會以它取代 `req.response`,`resultOf` 即與實際送出者不同.
- 站點:`_genGuard` 內 3 處(verify、check、can),已套.
- 盤點:`git grep --untracked -nE "askCheck\(" -- src`(定義 1,呼叫 3);`git grep --untracked -nE "readCheckReply\(|toJsonText\(|pickHeaders\(" -- src`(定義 3;呼叫:`toJsonText` 4、`pickHeaders` 2,`readCheckReply` 以函數交給 `askCheck`).
- 測試:`api-checks`〈the result of opt.verify〉〈the result of opt.can〉〈the result of gate.check〉,三者用同一組結果表;`{ reply }`、逐路由核對沒有漏驗與沒有收本體者見同檔〈a route with a check of its own〉.新增一種結果時兩邊會一起測到;請求已結束者見同檔〈while a check is running〉.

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

- 規則:Host、Origin、verify、check、can 與串流路由之標頭檢查都在 `onPreAuth`(早於 hapi 讀本體);關卡之程式不讀 `req.payload`.
- 盤點:`git grep --untracked -nE "\.payload\b" -- src`(6 列,其中 1 列為 `_genBodyTimer` 之說明文字,其餘為設定 `settings.payload`、`options.payload` 與例外之驗證結果;程式碼內沒有 `req.payload`).
- 測試:`api-body`〈the body is not read before the gate〉.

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
| `opt.verify`、`opt.can`、路由之 `gate.check` | `_askCheck` | 已套 |
| `opt.toReply` | `_genReply` 內 try/catch;回傳 Promise 者不採用,其拒絕以 wsemi 之 `pm2resolve` 接住(值於 async 函數內交回:直接回傳者,改了型別標籤之 Promise 不被辨認而成為未處理之拒絕) | 已套 |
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
- 盤點:`git grep --untracked -nE "isPlainObj\(" -- src`(16 處:`_readRouteDefs` 6、`_readAttachArgs`、`_readCheckReply` 各 3、`_toJsonText`、`_readGateOpt`、`genExtMiss` 各 1 皆用於不合即拒收或略過整個物件;`_buildRoute` 1 處判斷伺服器層之 `cors`,不含函數).以它決定「要不要外包」者須為 0 處.
- 測試:`api-handler`〈errors that hapi alone can not handle〉(18 種例外 × 15 個位置,另有 reject 與回傳兩種交出方式;無法讀取 `pipe` 之物件 × 可回傳物件之 9 個位置)、〈errors of pre, ext and failAction〉(項目之三種形式 × 各位置;要有回傳 `h.abandon` 之案:只拋一般例外者,沒有外包亦得到 500,測不出)、〈extensions that the server gives to all routes by routes.ext〉(4 個擴充點 × 兩種掛載方式 × 各種結果)、`api-routes`〈extensions that hapi adds while it registers a route〉.

## R8 選項只讀一次,安全類選項嚴格

- 規則:選項只由 `src/_readGateOpt.mjs` 讀取,之後一律用讀取結果;關係到誰能進來者(`token`、`verify`、`can`、`usePublic`、`tokenHeader`、`allowedHosts`、`allowedOrigins`)無效即拋錯,其餘(含 `nameVerify`、`nameExternal`、`nameSelfGuarded`)改用預設.未知鍵拋錯.陣列取副本.
- 規則:只檢查而不註冊之 `gate.check` 與 `gate.route` 共用 `_genGate` 之 `readDefs`,不得另寫檢查;`attach` 之前沒有伺服器,只略過取決於伺服器設定之 `routes.json.escape` 一項.`server.rules` 與處理函數之 `defaults` 所給之 `ext` 於註冊時才查得出,`gate.check` 恆不檢查(README〈其餘成員〉寫明).
- 交給 wsemi `getDiag` 者為讀取結果 `{ funLog, logDetail }`,不可為 `opt`:它自行讀取所收物件之各鍵(含原型上者),直接給 `opt` 即讀第二次.盤點:`git grep --untracked -nE "getDiag\(" -- src`(1 處).
- `attach` 之參數由 `_readAttachArgs`、路由定義由 `_readRouteDefs`(RULES 表)讀取,做法相同.
- `createServGate`、`attach` 與 `genExtMiss` 之未知鍵都以 `_hasUnknownKey` 判斷而拋錯;`genFail` 之第四引數只取 `data` 與 `cause`,其他鍵忽略(刻意不套:它在處理失敗時才呼叫,拋錯會蓋掉原本之失敗).
- `allowedHosts` 各項經 `_normHost`(`new URL`)取主機名稱,解析不出者無效;Host 標頭之 IPv6 於 `_parseHost` 以同一函數正規化,兩邊才比得上.
- 盤點:`git grep --untracked -nE "getOptReader\(" -- src`(4 處);`git grep --untracked -nE "hasUnknownKey\(" -- src`(定義 1,呼叫 5:前述三者,與 `_readCheckReply` 2).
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
- 請求目標不含路徑者(`isNoPath`)不屬任何路由,於 `onRequest` 即以 `badRequest` 回 400,不交給 hapi 比對路由.自建模式排在來源判定之後、特殊路由之時限起算之前;外部模式另掛一個 `onRequest`,只看此事與 R17,其餘請求原樣通過.同一伺服器有多個關卡者由第一個回覆,同一擴充點其後之函數不再執行,故不會重複回覆或重複記錄.
- `http`、`https` 等網址只有主機名稱者,`req.path` 為 `/`,依一般路徑處理.`isNoPath` 之判準為 `req.path` 不是非空字串,或網址可解析而 `req.path` 不含斜線:HTTP/2 之 `:scheme` 不是 http 或 https 時,`:path` 可為沒有主機名稱之網址,其 `req.path` 為非空而不是路徑.網址不能解析者(`req.url` 為 `null`)由 hapi 回 400,外部模式須維持其原本之形狀.
- 請求行為完整網址而主機與 Host 不同者一律拒絕(`_isOtherTarget`):hapi 以網址內之主機比對 `vhost`,不看 Host 標頭.
- hapi 因 Host 而回之 400 改為 `badHost`,只限沒有到過關卡 `onRequest` 者(請求狀態之 `entered`);到過者之 400 與 Host 無關.
- 自訂協定之來源(如 `app://main`)由 `_isAppOrigin` 檢查寫法(網址規則對它不定義來源,`URL.origin` 為字串 `'null'`),請求之 Origin 須與所列者逐字相符.Origin 為 `null` 者只有 `'*'` 才通過:`'null'` 不是可列之值,會送出 `null` 之 `file:`、`blob:`、`data:`、`about:`、`javascript:` 亦不可列.`'self'` 只適用於 http 與 https(`_judgeSource` 之 `isOrigin`),`'self'` 本身不得與 Origin 之文字比對.
- 特殊路由(未知路徑、被拒之預檢)之失敗回覆,允許之來源才帶 CORS 標頭;伺服器之 `routes.cors.credentials` 成立者另帶 hapi 於一般路由所給之兩個標頭(`_genReply` 之 `setCredentials`,讀公開之 `req.server.settings`;可讀標頭之清單為空時,與 hapi 相同不給第二個).路由之 `options.cors` 不影響特殊路由.
- 路由之 CORS 只由 `_buildRoute` 之 `buildCors` 決定.外部模式未給 `allowedOrigins` 時,伺服器層有 `routes.cors` 才沿用路由之 `cors`,否則為 `false`:路由只給 `maxAge` 時,hapi 會以預設值對全部來源開放.
- 盤點:`git grep --untracked -nE "judgeSource\(" -- src`(定義 1,呼叫 3);`git grep --untracked -nE "isNoPath\(" -- src`(5 列:定義 1,呼叫 3[自建、外部與 `genExtMiss` 各 1],說明之範例 1);`git grep --untracked -nE "isAppOrigin\(" -- src`(定義 1,呼叫 1).
- 測試:`api-source`(請求目標見〈a request target without a path〉)、`e2e-origin`(真瀏覽器送出之 Origin).

## R16 權杖標頭重複者視為沒有權杖

- 規則:權杖只由 `src/_readToken.mjs` 讀取.同一標頭出現兩次以上者視為沒有權杖,不取其一.唯一例外為 HTTP/2 之 `cookie`:該協定准許請求端拆成數個標頭並要求接回,故取 Node 已以 `; ` 接回之值;HTTP/1.1 之 `cookie` 不在此例.
- 盤點:`git grep --untracked -nE "countHeader\(|isRepeated\(" -- src`(4 列:`countHeader` 定義 1、呼叫 2[`_judgeSource` 之 Host 與 `_readToken`],`isRepeated` 呼叫 1).
- 測試:`api-checks`〈reading the token〉(HTTP/2 拆成 1、2、3 個者通過;HTTP/1.1 兩個者與其他標頭兩個者拒絕).

## R19 未命中路由者於收取本體之前回覆

- 規則:hapi 對未命中任何路由者先收下並丟棄整個本體才回 404,此類請求不經任何路由之驗證與大小限制.自建模式由 R9 之時限負責;沒有掛關卡之伺服器與外部模式由宿主掛上 `src/genExtMiss.mjs` 所產生之 `onRequest`.本套件不自動掛上:外部模式不管別人之路由.
- 規則:是否命中只以 hapi 公開之 `server.match` 判定,每個請求當下比對,故掛上後才註冊之路由照常可命中.路徑不以 `/` 起首者自第一個 `/` 起比對,與 hapi 相同;拋錯者(無法解碼)回 400.
- 規則:回覆之狀態碼、本體與標頭同 hapi 自己對該請求之回覆;請求目標不含路徑者 hapi 不回覆,由本函數回 400.
- 規則:`OPTIONS` 命中 hapi 內建之預檢路由者,不帶本體時放行,帶本體時視為未命中;有自己之 `OPTIONS` 路由者屬命中,帶本體亦放行(由該路由之設定限制).
- 規則:`onlyBody` 為 `true` 者只看帶本體之請求(`hasBody`:有 `transfer-encoding`,或 `content-length` 大於 0,為 hapi 決定是否先收本體之同一依據),其餘一律放行,含請求目標不含路徑者.
- 掛上之時點由宿主決定:擴充依註冊次序執行,改寫網址者須先於它註冊.
- 特殊路由之辨認用 `_isSpecial`(R17 所列之非公開值),不另寫.
- 盤點:`git grep --untracked -nE "server\.match\(" -- src`(1 處);`git grep --untracked -nE "isSpecial\(" -- src`.
- 測試:`api-extMiss`(HTTP/1.1 與 HTTP/2 × 兩種設定 × 各種請求目標與本體之送法;次序、後註冊之路由、`vhost`、CORS 標頭與純 hapi 逐項相同).
