# 規則帳本

本檔為藍圖:以規則為單位記程式碼須長成什麼樣、站點全集、盤點指令與對應測試.現況見 `sgud/state/state.md`.

- 來源:本套件之規格,上位原則為跨套件規格〈服務端之檢測原則〉(D1 至 D6)、〈輸入參數之檢測機制〉(V、K)、〈診斷輸出與遮罩〉.
- 判準用語:**已套**、**未套**(待修)、**刻意不套**(附理由).
- 盤點指令於套件根以 Git Bash 執行;`--untracked` 使尚未提交之檔也列入.

## 分冊索引

2026-12-30 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、公開入口、平台、dist、範例、測試之守門、改動範圍與測試檔 | R1、R12～R15、〈改動範圍與測試檔〉 |
| `rulebook_check.md` | 檢查結果恰為 true 才通過、路由經過關卡之依據、驗證之前不碰本體、使用端函數之外包、選項之讀取、收本體之時限、來源之判定、權杖標頭重複、未命中路由者於收取本體之前回覆 | R2～R4、R6、R8～R10、R16、R19 |
| `rulebook_reply.md` | 唯一之失敗出口、訊息固定、紀錄之內容、已交出之回覆不再更換、作為回覆之串流 | R5、R7、R11、R17、R18 |

## R1 公開者只有四個檔,測試接縫不公開

- 規則:`src` 內檔名不以底線起首者即為公開,恰為 `createServGate`(`package.json` 之 `main`),與供沒有掛關卡之伺服器使用之 `genExtMiss`、`isNoPath`、`holdStream`(以 `w-serv-gate/src/<名稱>.mjs` 匯入,不另建 dist).四者皆有 JSDoc、README 一節,並列入 README 之 API 標記區;新增公開者須同時補齊.
- 規則:`createServGate` 只收一個參數;核心在 `src/_genGate.mjs`,其第二個參數 `limits`(本體時限)只供測試縮短時間.正式值只在 `src/_bodyLimits.mjs`,且已凍結.時限不得成為選項、環境變數或回傳成員.
- 盤點:`git grep --untracked -nE "genGate\(|_bodyLimits" -- src`(程式碼 3 處:`createServGate` 之匯入與呼叫,`_genGate` 之定義);`git ls-files -co --exclude-standard -- "src/[!_]*"`(4 檔).
- 測試:`unit-options`(a second argument is ignored)、`api-limits`(正式值與「不能由外部給」)、`api-extMiss`、`api-holdStream`.

## R12 不依賴平台

- 規則:`src` 只用 Node 內建之 `async_hooks`(R17)、`crypto`、`http`(HTTP/2 之錯誤碼寫成常數,不匯入 `http2`);不讀寫檔案、不起子行程、不組路徑、不讀環境變數.
- 盤點:`git grep --untracked -nE "from '(fs|path|os|child_process|process|url)'|process\.|win32" -- src`(2 處,皆為 JSDoc 之範例文字:`createServGate`、`holdStream`).

## R13 dist 只有一個檔,且兩種載入方式皆可用

- 規則:`toolg/gDistRollup.mjs` 只建 `createServGate.mjs`,以 `hookNameDist` 定名為 `w-serv-gate`(即 `package.json` 之 `main`);用到之 Node 內建模組須同列於 `globals` 與 `external`.
- 盤點:`git grep --untracked -hoE "^import .* from '[a-z_]+'" -- src | sort -u`,所匯入之模組須與該檔之 `external` 相同(`async_hooks`、`crypto`、`http`).
- 測試:`unit-dist`.

## R14 範例只有 README 一份

- 規則:可執行之範例以 `//example: <名稱>` 起首,測試自 README 取出執行;測試與文件內不得另存一份.
- 規則:README 各表與說明所寫之特殊情形(哪一種請求得到哪一個狀態碼),於 `api-readme`〈what the tables say about the special cases…〉同一案內核對原句與實跑之結果.改寫該句者須一併核對該案;新增特殊情形者加一案.
- 測試:`api-readme`(ex1 至 ex6、d6,與上項).

## R15 測試之守門

- 規則:對真實之 `Hapi.server()` 執行,只聽 `127.0.0.1`,埠由系統配發;伺服器一律由 `test/tools/gateKit.mjs` 之 `useKit` 建立,案末關閉並斷言沒有未處理之 rejection、沒有連到本機以外;請求目標不含路徑之案另以子行程執行(`test/tools/targetServer.mjs`),案末結束該行程.瀏覽器以啟動參數使本機以外之名稱解析失敗.
- 規則:測試本身不等待正式之 10 秒與 60 秒;由 `LIMITS` 縮短,正式值另由 `api-limits` 斷言.
- 規則:斷言不得取決於「幾毫秒內完成」.要判斷適用哪一個時限,於請求開始時設定同長之參考計時器,看記錄當下已到期者(`api-body` 之 `ruler`);要測「之後才完成」者,由測試於收到回覆後放行,不以較長之 `sleep` 代替;等待正向結果用 `until`.固定之 `sleep` 只用於確認「沒有發生」.
- 規則:預期成功之結果不得與縮短後之時限競爭.本體分段送出而預期收到回覆者,該案之時限放寬為 5000 毫秒;預期為某一種失敗(如 400、413)者亦同,否則較短之 `payload.timeout` 先到期而得 408,較短之寬限則於回覆送完前中斷串流;用戶端中途離開之時點依伺服器端狀態觸發(`call` 之 `leave`),不以毫秒數;斷言伺服器端紀錄(`results`、`logs`)之前,先以 `until` 等其筆數.
- 規則:斷言不可放在可能一次都不執行之處:寫在 `for await`、`data` 監聽或條件式內者,須另斷言總量(讀到之位元組數、執行之格數)或對每一格都斷言.預期讀到 0 位元組者,另有同一讀法讀得到全部之對照.
- 盤點:`git grep --untracked -nE "\.ms\b" -- "test/*.test.mjs"`(1 處,為分段送出之間隔;用戶端耗時不作斷言).
- 盤點:`git grep --untracked -nE "\bms: [0-9]+" -- "test/*.test.mjs"`(12 處:分段送出 7 處,預期成功者之時限皆已放寬或該階段沒有短時限;等候上限 5 處,皆為預期回覆後連線或串流仍開著、或預期沒有回覆者).
- 盤點:`git grep --untracked -nE "Hapi\.server\(" -- test`(gateKit 與 targetServer 各 1 處,其餘為對照用或刻意測無效參數者,須自行關閉).

## 改動範圍與測試檔

| 改動 | 測試檔 |
|---|---|
| `_readGateOpt`、`_readAttachArgs`、`_hasUnknownKey`、`_genFailMaker`、`_isKind` | `unit-options`、`api-log`(`funLog`、`logDetail`、`gate.log`) |
| `_readRouteDefs`、`_buildRoute`、`_hasOuterExt`、`_nameRoute`、`_textVhost`、`_genGate` | `api-routes`、`api-handler` |
| `_askCheck`、`_readCheckReply`、`_toJsonText`、`_pickHeaders`、`_genGuard`(權杖、`verify`、`check`、`can`、`stopOver`)、`_readToken`、`_countHeader`、`_genStateOf`、`_isOver` | `api-checks`、`api-log`、`api-early`、`api-body`、`api-reply` |
| `_judgeSource`、`_parseHost`、`_normHost`、`_isOtherTarget`、`_isOrigin`、`_isAppOrigin`、`_isHostRefused`、`_isBadPreflight`、`_isSpecial` | `api-source`、`unit-options`、`e2e-origin`(`_isSpecial` 另加 `api-extMiss`) |
| `genExtMiss`、`isNoPath` | `api-extMiss`、`api-source` |
| `_keepReply`、`_holdStream`、`holdStream`、`_keepClose`、`_genGate` 之 `onRequest`、`onPreAuth` 與 `onPreResponse` | `api-early`、`api-handler`、`api-log`、`api-reply`、`api-body`、`api-holdStream` |
| `_genBodyTimer`、`_judgeStreamBody`、`_bodyLimits`、`_genReply` 之 `endStream` | `api-body`、`api-limits` |
| `_guardRouteFun`、`_guardInputFun`、`_toHapiError`、`_readBoom`、`_failOfStatus`、`_failKinds` | `api-handler`、`api-reply` |
| `_genOutlet`、`_genReply` | `api-handler`、`api-reply`、`api-log`、`api-body`、`api-early` |
| `_genReport`、`_reasons`、`_toSafeError` | `api-log`、`unit-safeError`、`api-readme`(代碼表) |
| README 之範例,與各表所寫之特殊情形 | `api-readme` |
| `toolg/gDistRollup.mjs`、`src` 之匯入 | `unit-dist` |

沒有標準圖:本套件沒有畫面,`e2e-origin` 只斷言瀏覽器實際送出之 Origin 與結果.
