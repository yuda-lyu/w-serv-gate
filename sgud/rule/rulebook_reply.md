# 規則帳本:失敗出口、紀錄與回覆

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## R5 唯一之失敗出口(D5)

- 規則:失敗之本體只由 `src/_genReply.mjs` 產生(路由之 `gate.check` 所給之 `{ reply }` 於 R2 讀取後,亦經此送出);關卡自己之拒絕一律經 `deny`,例外一律經 `replyError`.固定訊息只在 `src/_failKinds.mjs`;只有 `clientError` 用 Node 之標準文字.例外之文字、標頭與本體不送出(標頭只留 `retry-after`、`allow`).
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
- 盤點:`git grep --untracked -nE "h\.response\(|\.takeover\(" -- "src/_*"`(6 列:`_genReply` 2 列,`_genOutlet` 之 `deny` 與 `stopError` 各 1 列,`_genGuard` 之 `stopOver` 2 列;`genExtMiss` 不經關卡,見 R19);`git grep --untracked -nE "[^a-zA-Z]deny\(" -- src`(13 處).
- 測試:`api-handler`、`api-reply`、`api-body`〈failures of the body…〉;各案以標記字串斷言例外文字不出現於回覆與預設紀錄;離開與換掉回覆之各種組合見 `api-log`〈a client that leaves while the handler runs〉〈an own onPreResponse that answers by itself and returns h.abandon or h.close〉、`api-reply`〈failures after the reply is made〉;標頭送出後以 4xx 之 Boom 出錯者見 `api-reply`〈streams〉;比對路由之前以串流回覆者見 `api-early`〈a stream given as the reply by an own onRequest registered after attach〉;本體時限到期後才到出口者見 `api-body`(reached while an own onPreResponse is still running);失敗回覆送完後才得到例外者見 `api-body`(the limit of the body reached while a failure is being sent).

## R7 訊息固定,不含輸入值(V20)

- 規則:拋出之訊息只含位置、規定與固定文字,不含輸入值與被接住之例外文字.
- **例外(規格第 11 節及第 2.4、3 節已裁示)**:`gate.route` 與啟動檢查之訊息帶路由之方法、路徑與 vhost,因為要讓人找得到是哪一條;這些值取自套件自己之定義,不是請求內容.
- `named` 會轉送 `err.message`,只用於包本套件自己之讀取函數,所包者皆為固定訊息.`_toHapiError` 沿用例外之文字,只給使用端自己之 `failAction` 讀取,不送出.
- `_toSafeError` 讀取 `message` 只供紀錄(R11),不送出.
- 啟動檢查之訊息以 `attach:` 起首,並寫明設定所屬之函數(`opt.selfGuarded` 與 `opt.external` 屬 `gate.attach`):它於 `server.start()` 時才拋出,只寫鍵名者找不到要改哪裡.
- `attach` 與啟動檢查之訊息所列之選項名稱可由 `opt.nameExternal`、`opt.nameSelfGuarded` 換成包裝套件自己之名稱(`_genGate` 之 `toNames`):只置換程式常數之部分,路由名稱於置換之後才接上;未給者逐字不變.`opt.nameVerify` 只用於 `usePublic` 之訊息,作法不變.
- `genExtMiss` 轉送 `err.message` 者亦為包選項讀取器之固定訊息.
- 盤點:`git grep --untracked -nE "err\.message" -- src`(4 處,即上列四者).
- 測試:`unit-options`〈strict keys〉、`api-routes`〈declarations〉.

## R11 紀錄只經 report,摘要不含請求內容

- 規則:請求之失敗一律經 `src/_genReport.mjs`;`route` 用樣板不用實際網址;例外只以 `errType`、`errCode` 出現於摘要,例外交給 `detail`(經 wsemi `getDiag` 遮罩).屬請求端造成者不寫主控台.
- 規則:原因只以代碼(`reasonCode`)傳給 `report`,文字(`reason`)只在 `src/_reasons.mjs` 對照;代碼一經發布即不改名,新增者於該檔與 README〈紀錄〉之表各加一列.`attach` 之兩種警告只有代碼(`noVerification`、`externalOnly`),其文字即標籤.
- 規則:沒有 `funLog` 而 `logDetail` 為 `true` 者,主控台之第二個引數為摘要加 `err`(`getDiag` 於此只印 `detail`,故由 `_genReport` 併入摘要);有 `funLog` 者 `detail` 仍為例外本身.
- 規則:與請求無關之失敗只經 `gate.log`(`_genReport` 之 `reportTask`),與請求共用 `getDiag` 之 `funLog`、`logDetail` 與遮罩;永不拋錯,種類之格式與 `genFail` 同一判斷(`_isKind`),不合者記為 `unknown` 而不寫出所給之值.
- 規則:4xx 例外之 `detail` 一律先經 `_toSafeError` 重建,只取 `name`、`message`、`code` 與呼叫位置.採「只交出已知安全之欄位」,不逐一列舉要刪者:hapi 與其解析器會把 cookie、網址、本體之原文附在例外上,種類隨版本而異.5xx 與 `genFail` 之 `cause` 不經此處,但其 `data` 為 hapi 之請求或回覆物件者(hapi 表示離開或送出失敗之例外即是)仍由 `_genReport` 改用 `_toSafeError`:由該物件可取得整個請求.
- 盤點:`git grep --untracked -nE "console\." -- src`(0 處);`git grep --untracked -nE "toSafeError\(" -- src`(定義 1,呼叫 3:`_genOutlet` 2、`_genReport` 1);`git grep --untracked -nE "isKind\(" -- src`(定義 1,呼叫 2);`git grep --untracked -nE "reason: " -- src`(1 處,在 `_genReport`).
- 測試:`api-log`(every refusal by the gate has its own kind, reason, code…)〈gate.log: a failure that belongs to no request〉、`api-readme`(代碼與 README 之表相同)、`api-log`〈the content of the request in an error of 4xx is not given to funLog〉(每一種附加屬性一案,另含 5xx 而 `data` 為 hapi 物件者)、`unit-safeError`.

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
- 使用之 hapi 非公開者只有下列六項,不得再增加.**hapi 升版時須複查**:於套件根執行 `grep -nE "_lifecycle\(|_reply\(|_setResponse\(|_isReplied|_error\b|'_special'" node_modules/@hapi/hapi/lib/*.js`(現行依據為 `@hapi/hapi` 21.4.15),並確認 `_setResponse` 於 `info.completed` 大於 0 時仍只釋放所給之回覆;另跑 `api-early`,其〈what is used of hapi〉於成員改名、移除或 `src` 多用一個時失敗.
  - 請求物件之 `_lifecycle`、`_reply`、`_setResponse`、`_isReplied`:只在 `_keepReply`,沒有前三者時不作用.
  - 回覆物件之 `_error`:只在 `_genOutlet`(R5 之 `isThrown`).
  - 特殊路由之 `method` 值 `'_special'`:只在 `_isSpecial`.
- R2 之 `stopOver` 與 R5 之 `isCut` 對同一情形之判斷保留:本規則因 hapi 之成員改變而不作用時仍須成立.
- 不增加等候:出口與本規則皆不讓出事件迴圈.
- 盤點:`git grep --untracked -nE "keepReply\(|isLate\(|AsyncLocalStorage\(" -- src`(7 列:`AsyncLocalStorage` 1,`keepReply` 定義 1、呼叫 2[自建與外部各 1],`isLate` 呼叫 3[`_keepReply`、`_isOver`、`_genOutlet` 各 1]);`git grep --untracked -nE "isEarly\(" -- src`(2 列:皆在 `_genGate` 之 `onPreResponse`);`git grep --untracked -nE "\._(lifecycle|reply|setResponse|isReplied)" -- src`(只在 `_keepReply`);`git grep --untracked -nE "\._error|'_special'" -- src`(3 列:`_genOutlet` 2,`_isSpecial` 1);`git grep --untracked -nE "closeStream\(|afterSteps\(" -- src`(4 列:`_holdStream` 1、`_keepReply` 2、`_genReply` 1).
- 測試:`api-early`;不採用之回覆皆釋放見同檔〈streams given by the steps〉與 a value of the handler that hapi has to close…,標記不留住請求見〈what a request is kept by〉,交出之當下判定見〈options.timeout.server is reached before the steps begin〉.

## R18 作為回覆之串流恆有 error 之監聽

- 規則:由 hapi 讀完本體之路由,接收本體之各串流(解壓、multipart 之各部分、存檔)之 `error` 由 hapi 自己監聽,本套件不另加:監聽於其相依之 `@hapi/subtext` 內,故 `@hapi/hapi` 須為 21.4.15 以上之 21 版(README〈Installation〉).**hapi 升版時須複查**:於套件根執行 `grep -nE "\.on\('error'" node_modules/@hapi/subtext/lib/index.js`(解壓、各部分、存檔之計數與寫入各有 1 處),並跑 `api-early`〈a body that is damaged while it is being received〉.
- 規則:使用端函數所給之串流(回傳值、以串流為內容之回覆、各擴充點以 `takeover` 交出者)自取得起即有 `error` 之監聽,只在 `src/_holdStream.mjs` 掛上,同一串流只掛一次.站點 3 處:路由之函數於 `_guardRouteFun`(含 `pre` 之值),其餘於 `_keepReply` 之 `_setResponse` 與 `_reply`.
- 規則:供沒有掛關卡之伺服器使用之 `src/holdStream.mjs` 為同一份,另開啟 `isReplay`:於 hapi 取用前即已出錯或關閉者,取用後再發出一次該事件,使 hapi 結束該請求.關卡之路由不開啟:由出口判為 `badResponse` 而回 500,較中斷連線明確.
- 規則:交給 hapi 作為回覆之串流,交給各監聽之 `error` 值另先經 `_toHapiError`(改寫該串流之 `emit`,同一串流只改寫一次),只在 `_keepReply` 之兩處與公開之 `holdStream`(第二個參數).`_guardRouteFun` 只掛監聽:`pre` 之值等由使用端函數自行讀取者不是回覆,其例外須為原物件,與沒有關卡時相同.
- 規則:`error` 發生時除本套件之監聽外沒有其他監聽者(含只執行一次者),由本套件銷毀該串流,使出口得以判為 `badResponse`;銷毀時所拋之例外不理會.有其他監聽者時不銷毀,由該監聽者處置.
- 規則:每個串流只掛一個監聽,為最先執行者:其他監聽可能於執行時自行移除(只執行一次者,與在其內 `off` 者),故須於最先判斷有沒有其他監聽.該串流之 `listenerCount('error')` 不計入本套件之監聽(`hideLook`):Node 之 `pipe` 於其監聽移除自己後,以監聽數為 0 判斷沒有其他人處置而自行銷毀串流.
- 規則:中斷與紀錄仍由 `_genOutlet` 之 `watchStream` 負責(R5),紀錄之例外取串流之 `errored`.
- 刻意不套:串流路由與 `GET`、`HEAD` 之本體,其接收者為使用端自己之串流,`error` 須由使用端得知;`selfGuarded` 之路由自行以 `output: 'stream'` 接收本體者,由註冊它的套件負責(README〈界限〉第 4 點);外部模式之其他路由,以及使用端自己之 `onRequest` 自行回覆而不經關卡者(在 `attach` 前註冊者,與外部模式),維持 hapi 原本之行為.
- 盤點:`git grep --untracked -nE "holdStream\(" -- "src/_*"`(定義 1,呼叫 3);`git grep --untracked -nE "[^a-zA-Z]hold\(" -- src`(1 處,在公開之 `holdStream`).
- 測試:`api-early`〈the streams that receive the body〉〈a body that is damaged while it is being received〉〈streams given by the steps〉、`api-holdStream`、`api-reply`〈streams〉(各種 `error` 之值;由處理函數自行讀取者;〈a stream whose error is passed on by emit before the reply is sent〉).
