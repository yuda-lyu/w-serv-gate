# 狀態

只記現況.藍圖見 `sgud/rule/rulebook.md`,過程與教訓見 `sgud/exp/experience.md`.

## 功能

| 功能 | 現況 | 規則 | 測試 |
|---|---|---|---|
| 選項讀取與檢查(每鍵只讀一次,含 `funLog`、`logDetail`);`attach` 之錯誤訊息可代入包裝套件之選項名稱(`nameExternal`、`nameSelfGuarded`) | 已完成 | R1、R7、R8 | `unit-options`、`api-log` |
| `attach`(自建與外部兩種模式)、啟動檢查、`selfGuarded` | 已完成 | R3、R8 | `unit-options`、`api-routes` |
| `route` 之宣告檢查與註冊;`check` 只檢查而不註冊 | 已完成 | R3、R7、R8 | `api-routes` |
| 權杖、`verify`、`can`,與路由自己之 `{ check }`(含 `{ reply }`) | 已完成 | R2、R4 | `api-checks`、`api-routes` |
| 供沒有掛關卡之伺服器與外部模式之宿主使用之公開函數 `genExtMiss`、`isNoPath`、`holdStream` | 已完成 | R1、R10、R18、R19 | `api-extMiss`、`api-holdStream` |
| Host、Origin(含自訂協定之來源)、CORS(含未知路徑之憑證標頭)、預檢、請求目標不含路徑 | 已完成 | R10 | `api-source`、`e2e-origin` |
| 收本體之時限與串流路由之標頭檢查 | 已完成 | R4、R9 | `api-body`、`api-limits` |
| 失敗之固定回覆、`genFail`、`toReply` | 已完成 | R5、R6 | `api-handler`、`api-reply` |
| 使用端函數之外包(含 `pre`、`ext` 之項目不是純物件者,與回傳值無法讀取 `pipe` 或 `then` 者);伺服器之 `routes.ext` 亦外包,`server.rules` 與處理函數之 `defaults` 所給之 `ext` 不接受 | 已完成 | R3、R6 | `api-handler`、`api-routes` |
| 已交出之回覆不再更換(請求本體之後還有不合語法之內容者,回 400 而服務照常) | 已完成 | R17 | `api-early` |
| 例外之 `connection` 標頭恰為 `close` 者,HTTP/1.1 之回覆保留之 | 已完成 | R5 | `api-early`、`api-handler` |
| 接收本體之串流由 hapi(21.4.15 以上)監聽 `error`;使用端函數所給之串流恆有 `error` 之監聽,只有作為回覆者,其 `error` 值才經轉換 | 已完成 | R18 | `api-early`、`api-reply` |
| 自建模式之使用端以 `attach` 後註冊之 `onRequest` 給串流者,送到一半出錯或提早關閉即中斷並記錄 | 已完成 | R5 | `api-early` |
| 紀錄(含原因之固定代碼 `reasonCode`)、與請求無關之紀錄 `log`、`resultOf`、`table`、`tokenOf` | 已完成 | R3、R11 | `api-log`、`unit-safeError`、`api-routes`、`api-checks` |
| 打包檔 | 建置腳本已完成;`dist/` 早於 `src` 之後續修正,發布時重建 | R13 | `unit-dist` |
| README 之範例,與各表所寫特殊情形之核對 | 已完成 | R14 | `api-readme` |

## 已知缺口與待辦

- 已知界限:hapi 解析本體之前(驗證方案之 `authenticate`,或在 `attach` 後註冊之 `onPreAuth`)自行讀取 `req.raw.req` 者,受本體時限約束而可能中斷慢速上傳;無法分辨是使用端在讀取還是 hapi 在丟棄,改法見 README〈界限〉第 20 點.
- 已知界限:HTTP/2 之處理函數開始讀取本體後永不完成者,回覆照常送出,`response` 事件則可能不觸發(README〈界限〉第 7 點;沒有關卡之 hapi 亦同).
- 已知界限:不由關卡監看之串流(`selfGuarded` 之回覆,與使用端以 `attach` 後註冊之 `onPreResponse` 換成者)於送出之前即出錯者,請求可能沒有回覆;同一串流經由兩份不同安裝之本套件交出者不支援(README〈界限〉第 2、4 點).
- 已知界限:伺服器之 `routes.ext` 與 `server.rules`(或處理函數之 `defaults`)給同一擴充點者,後者不執行也不拋錯:註冊後之設定看不出它曾存在.要拋錯須讀 hapi 非公開之成員(R17 不許增加).已寫於 README〈路由之宣告〉.
- 已知界限:外部模式之預檢,路徑無法解碼者為 hapi 之 500:落在 hapi 自己之特殊路由,無從得知屬哪一條路由,而其他路由不歸關卡.自建模式為 400.
- 外部模式下,未命中任何路由而帶本體之請求由宿主掛上 `genExtMiss` 處置,關卡不自動掛上(R19).HTTP/2 者於回覆後不主動關閉該串流,與 hapi 自己之回覆相同.範圍請求之 206 與 416 由 hapi 送出,不需要者以 `response: { ranges: false }` 關閉(README〈界限〉第 11 點).
- 其餘規則皆已套.刻意不套者見規則帳本 R6 之表(物件形式之處理函數、驗證規則物件、伺服器層之預設驗證函數、使用端自己之 `server.ext`).
- 界限見 README〈界限〉.
- hapi 升版時須重跑全部測試:出口改寫 `response.source`、`pre[0]` 之位置、特殊路由之流程、`req.mime` 之賦值時機與 `GET`、`HEAD` 不讀本體(規則 R9)、回覆物件之 `_error`、請求物件之 `_lifecycle`、`_reply`、`_setResponse`、`_isReplied` 與特殊路由之 `method` 值 `'_special'`(規則 R17,複查指令亦在該條)、`route` 事件於註冊當下同步發出(規則 R3)、路由設定之合併次序(規則 R6)皆依賴 hapi 之現行行為(現行依據為 `@hapi/hapi` 21.4.15),本體損壞時之處置另依賴其 `@hapi/subtext`(規則 R18).

- 已知界限:`output: 'file'` 之路由於收取途中遇分塊長度不合語法者,hapi 回 400 而留下已寫出之暫存檔;沒有關卡之 hapi 亦同.

## 最近一次驗證

- 現行版本:1.0.8.1.0.3 與 1.0.4 只升相依套件,`src` 與 1.0.2 相同(R17、R18;1.0.1 為首次發布,2026-12-24).
- 晚於 1.0.8(2027-01-02):`src` 50 檔、測試 16 檔.
  - 新增:公開函數 `genExtMiss`、`isNoPath`、`holdStream`(R19);路由之 `gate: { check: fn }`(R2).刪除:本體途中損壞之自寫處置(R18,改依 hapi 自身).
  - 整套執行 1,216 案全數通過(Node 26.15).改動之四檔(`api-checks`、`api-routes`、`api-early`、`api-readme`)對改前之 `src` 有 93 案失敗.
  - 未命中之處置與改前兩個使用端之寫法並排:HTTP/1.1 168 格、HTTP/2 54 格;`holdStream` 35 種結束方式.不同者皆列於 R19 與 README.
  - 機械變異 341 項(改動行之全部變異點):332 項被測試抓到,3 項補案後轉被殺,6 項等價.沒有在 Node 24 重跑.
- 晚於 1.0.5(sg1861,2026-12-29;外審 5 條與小改 6 項):`src` 46 檔、測試 14 檔.
  - 修正:伺服器之 `routes.ext` 外包,`server.rules` 與 `defaults` 之 `ext` 不接受(R3、R6);逐條註冊不掃描全表(R3);README 之失敗表補上不理會失敗之設定.新增:`check`、`log`、`reasonCode`、`nameExternal`、`nameSelfGuarded`、自訂協定之來源、未知路徑之憑證標頭、`logDetail` 於主控台併入摘要.
  - 整套執行 973 案全數通過(Node 26.15).新測試對 1.0.5 之 `src` 與 README 有 163 案失敗.
  - 與 1.0.5 並排(13 種設定,共 7,371 格):只有 8 格不同,皆為未知路徑之憑證標頭.
  - 逐條註冊 1,000 條:約 200 毫秒減為約 140 毫秒(hapi 本身約 90 毫秒).
  - 機械變異 抽樣 200 項(候選 543 項),198 項被測試抓到,2 項等價.沒有在 Node 24 重跑.
- 1.0.5(sg1734,2026-12-28;外審 9 條之修正):`src` 42 檔、測試 14 檔.
  - 修正 3 處:`pre`、`ext` 之項目不是純物件者亦外包(R6);`pre` 之 `failAction` 回傳 `h.continue` 者改由關卡回覆並記錄(R5、R6);`funLog`、`logDetail` 只讀一次(R8).README 各表之特殊情形已與實際之狀態碼核對(R14).
  - 整套執行 936 案全數通過(Node 26.15).新增之案對 1.0.4 之 `src` 與 README 有 24 案失敗;各項修正逐一改回,皆有案失敗.
  - 與 1.0.4 並排(六種設定,各 372 格):只有 27 格不同,皆為 README〈Breaking changes〉所列者,沒有由拒收變為放行者.
  - 沒有在 Node 24 重跑.
- 1.0.2(2026-12-26):`src` 42 檔、測試 14 檔.發布前以 `npm test` 整套執行(含真瀏覽器之 `e2e-origin` 與 `unit-dist`),909 案全數通過(Node 26.15);`api-early`、`api-reply`、`api-checks` 另於 Node 24.24 執行(371 案),全數通過.`api-early` 對 1.0.1 之 `src` 會失敗;R5(`connection` 標頭、`sendFailed` 之紀錄處、`isExpired`)、R6 之 `pipe`、R9 之關閉時機、R17、R18 之各項條件逐一拿掉,皆有案失敗;唯一例外為 `_reply` 內改寫 `emit` 之一處,拿掉後結果相同:hapi 隨即以 `_setResponse` 收下同一串流.正常與一般失敗之請求與 1.0.1 並排(HTTP/1.1、HTTP/2、`server.inject` 各 2,496 格,含兩種掛載方式與四種使用端擴充點):使用端沒有非同步擴充點者,狀態碼、標頭、本體、紀錄、`resultOf` 與事件先後只有兩種不同,皆限 HTTP/2:本體過大者現在會觸發 `response` 事件;逾 `options.timeout.server` 後處理函數才拋錯者,`resultOf` 現在恆為已送出之 503.使用端有非同步擴充點者另有少數格不同,皆屬與計時器或前一請求收尾之先後,或 1.0.1 之結果較差者.
- 執行環境:Windows、Node 26 與 24.沒有在 Linux 上實跑.
- 1.0.1:`src` 38 檔、測試 13 檔(含真瀏覽器之 `e2e-origin`).發布前以 `npm test` 整套執行且全數通過;`api-body` 有兩案曾於負載高時偶發失敗,皆為測試自己之時限過緊,已放寬(neither ends nor gives content-length 一案放寬後單獨連跑 10 次皆通過;ended by requestTimeout of the listener 一案之兩個計時起點原只差 100 毫秒,已改為 1,700 毫秒).
- 對抗審查七輪,程式修正皆已完成;第三輪起各項皆有測試,並以「改回修正前」證明該測試會失敗.
- 機械變異:前兩輪對全部 `src` 執行,存活者皆已補案或推演為等價;「被殺」數含少數誤判,複驗作法見 `sgud/exp/experience.md`〈二、測試〉.其後只對改動之行執行.
- 未提供之行為(已知,不修):型別為 hapi 不認得而路由沒有 `payload.allow` 者,收完本體才判定 415,`payload.timeout: false` 時此段不限時;`response.failAction` 不受 `options.timeout.server` 限制(hapi 之行為).
