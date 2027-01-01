# 回饋

對自有套件、全域技能、全域設定之調整提案.一條一列,只增不改;處置結果另記一列並寫「承接 #N」.

| 日期 | 類別 | 對象 | 內容 | 依據 |
|---|---|---|---|---|
| 2026-12-23 | 自有套件 | 自行建立 hapi 伺服器之各套件 | #1 hapi 會直接改寫路由函數拋出之例外物件;例外已凍結或屬性唯讀時,hapi 自己拋錯,請求懸置且行程出現未處理之 rejection.採用本套件時由 `gate.route` 註冊即有外包;採用前或不採用者,可於各套件之測試加一案「處理函數拋出已凍結之 Error 仍有回覆」 | `test/api-handler.test.mjs`〈errors that hapi alone can not handle〉 |
| 2026-12-23 | 自有套件 | 自行建立 hapi 伺服器之各套件 | #2 `pre` 項目之 `failAction` 為函數而拋錯時,hapi 不理會該例外並照樣執行處理函數;以它做檢查者等於放行.盤點各套件路由之 `pre` 有無此種寫法 | `test/api-handler.test.mjs`〈errors of pre, ext and failAction〉 |
| 2026-12-24 | 全域技能 | role-coder-for-test(變異驗證)與主控之機械變異工具 | #3 變異並行執行時,「被殺」可能是無關之案偶發失敗,會把存活者算成已殺.建議:①工具於結果檔保留失敗訊息(現只留案名);②跑到後段才被殺者,自動以判殺它之那一案單獨重跑,不再失敗者改列待確認;③技能補一條「判殺須能單獨重現」 | 本套件 219 個較晚之判殺中 17 個單獨重跑不失敗,其中 3 個確為誤判;`sgud/exp/experience.md`〈二、測試〉 |
| 2026-12-24 | 自有套件 | 自行建立 hapi 伺服器並記錄請求錯誤之各套件 | #4 hapi 與其解析器會把請求之原文附在 4xx 例外上:cookie 不合為 `header`、`states`、`failed`、`data`,網址不合為 `input`,本體為 `raw`、`data`.把例外物件整個交給紀錄函數、`util.inspect` 或錯誤收集服務者,會把 cookie 與本體寫進紀錄.盤點各套件之 `onPreResponse`、`server.events.on('request')` 與紀錄函數,改為只取 `name`、`message`、`code`、`stack` | `test/api-log.test.mjs`〈the content of the request in an error of 4xx is not given to funLog〉 |
| 2026-12-24 | 自有套件 | 以 HTTP/2 或串流回覆之各套件 | #5 hapi 於回覆之來源串流提早關閉時會正常結束回覆,請求端把不完整之內容當成完整;HTTP/2 之 `res.destroy()` 亦等於正常結束.未採用本套件而以串流回覆檔案者,須自行於來源串流未讀完即關閉時中斷 | `test/api-reply.test.mjs`〈streams〉;`sgud/exp/experience.md` 1.4 節 |
| 2026-12-24 | 全域技能 | role-coder-for-test | #6 補兩條:①斷言「紀錄或輸出不含某內容」時,以 `util.inspect(v, { showHidden: true, depth: null })` 檢查,並先確認標記字串在未處理之原物件上找得到(否則該案沒有鑑別力);②Node 之 `fetch` 不理會自給之 `host` 標頭,測虛擬主機或 Host 檢查須用 `http.request` | `sgud/exp/experience.md`〈二、測試〉;`test/api-readme.test.mjs` |
| 2026-12-24 | 自有套件 | 自行建立 hapi 伺服器而於擴充點改寫回覆之各套件 | #7 hapi 以另一個串流取代回覆時會關閉原串流;於 `onPreResponse`、`onPostHandler` 內以 `原串流.pipe(轉換串流)` 取代回覆者(壓縮、加密、加註記等),請求懸置到請求端離開.盤點各套件有無此種寫法,有則改於處理函數內以 `stream.pipeline` 相接 | README〈界限〉第 20 點;`sgud/exp/experience.md` 1.5 節 |
| 2026-12-24 | 自有套件 | 自行建立 hapi 伺服器而於擴充點改寫回覆之各套件 | #8 承接 #7:該項所引之 README〈界限〉現為第 19 點(原第 19 點已因修正而刪去) | README〈界限〉第 19 點 |
| 2026-12-28 | 全域技能 | role-coder-for-test | #9 §1 補一條:斷言寫於 `for await`、`data` 監聽、迴圈或條件式之內者,可能一次都沒有執行而照樣通過;須另斷言總量(讀到之位元組數、執行之格數),或對每一格都斷言.預期值為 0 者另有讀得到全部之對照 | `sgud/rule/rulebook.md` R15;`test/api-body.test.mjs`、`test/api-handler.test.mjs`(改前之測試在植入缺陷後仍全數通過) |
| 2026-12-28 | 自有套件 | 自行建立 hapi 伺服器而逐一外包使用端函數之各套件 | #10 hapi 之 `pre`、`ext` 項目可為類別之實例,亦讀取原型上之鍵;以 `isPlainObj` 決定要不要外包者會漏掉這些函數.盤點各套件有無此種寫法,有則改以「物件而非陣列」辨認並逐鍵取出 | `sgud/rule/rulebook_check.md` R6;`src/_buildRoute.mjs` 之 `isItem` |
| 2026-12-29 | 自有套件 | w-serv-hapi | #11 可改用本套件晚於 1.0.5 者新增之介面:①`gate.check` 取代以空的 `route` 另建一個關卡來檢查定義;②紀錄之 `reasonCode`(`verifyThrew`、`verifyTimeout`、`gateThrew`)取代以 `reason` 之文字分辨原因.兩者皆不急:現行作法仍可用,三句文字未改 | w-serv-hapi `src/WServHapiServer.mjs` 之 `gateDry`、`onGateLog`;README〈其餘成員〉〈紀錄〉 |
| 2026-12-29 | 自有套件 | w-restapi、w-md2docx | #12 升級本套件至晚於 1.0.5 者時,測試內比對整個紀錄摘要之處須補 `reasonCode`;w-restapi 另有一處比對 `logDetail` 之主控台輸出,例外改在 `err` 鍵內.w-serv-hapi、w-hc2png、w-screenctl 以正則或個別欄位比對,不受影響 | README〈Breaking changes〉;w-restapi `test/api-WRestapi-gate.test.mjs`、`test/api-routesToAPI.test.mjs`;w-md2docx `test/api-rmApiServer*.test.mjs` |
| 2026-12-29 | 自有套件 | 本套件、w-serv-hapi、w-conver-hapi | #13 外部模式下,未命中任何路由而帶本體之請求,兩個套件各有一份「收取本體之前即回 404」之處理.可收為本套件之選用功能(未給即與現行相同);須先定出它與宿主自己之 `onRequest` 之先後 | w-serv-hapi `src/WServHapiServer.mjs` 之 `refuseMiss`;w-conver-hapi `src/WConverhpServer.mjs` 之同類處理;`sgud/state/state.md`〈已知缺口與待辦〉 |
| 2026-12-29 | 自有套件 | 自行建立 hapi 伺服器之各套件 | #14 hapi 會把伺服器之 `routes.ext`、`server.rules`、物件形式處理函數之 `defaults` 所給之函數併入每一條路由;只外包路由 `options` 之函數者會漏掉它們.盤點各套件有無讓使用端給伺服器設定而只外包路由設定之寫法 | `sgud/rule/rulebook_check.md` R6 之第二張表;`test/api-handler.test.mjs`〈extensions that the server gives to all routes by routes.ext〉 |
