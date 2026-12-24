# 狀態

只記現況.藍圖見 `sgud/rule/rulebook.md`,過程與教訓見 `sgud/exp/experience.md`.

## 功能

| 功能 | 現況 | 規則 | 測試 |
|---|---|---|---|
| 選項讀取與檢查 | 已完成 | R1、R7、R8 | `unit-options` |
| `attach`(自建與外部兩種模式)、啟動檢查、`selfGuarded` | 已完成 | R3、R8 | `unit-options`、`api-routes` |
| `route` 之宣告檢查與註冊 | 已完成 | R3、R7 | `api-routes` |
| 權杖、`verify`、`can` | 已完成 | R2、R4 | `api-checks` |
| Host、Origin、CORS、預檢、請求目標不含路徑 | 已完成 | R10 | `api-source`、`e2e-origin` |
| 收本體之時限與串流路由之標頭檢查 | 已完成 | R4、R9 | `api-body`、`api-limits` |
| 失敗之固定回覆、`genFail`、`toReply` | 已完成 | R5、R6 | `api-handler`、`api-reply` |
| 使用端函數之外包 | 已完成 | R6 | `api-handler` |
| 紀錄、`resultOf`、`table`、`tokenOf` | 已完成 | R3、R11 | `api-log`、`unit-safeError`、`api-routes`、`api-checks` |
| 打包檔 | 建置腳本已完成;`dist/` 早於 `src` 之後續修正,發布時重建 | R13 | `unit-dist` |
| README 之範例 | 已完成 | R14 | `api-readme` |

## 已知缺口與待辦

- 已知而未處理,皆為回覆交出後 hapi 又以另一個回覆取代 `req.response` 之情形:請求端與伺服器端之結果不受影響,只有 `resultOf` 之 `status` 可能與實際送出者不同,`kind` 與紀錄皆正確.有三種:
  - HTTP/2 之失敗回覆大於串流視窗而請求端不讀取.
  - HTTP/2,處理函數或 `pre` 之 `failAction` 於 `options.timeout.server` 到期、503 正在送出之當下完成或失敗.
  - HTTP/2 而請求端沒有送完本體,`options.timeout.server` 與 `payload.timeout` 幾乎同時到期:請求端得到 503,`status` 為 408(兩者相差 10 毫秒以內可重現;`payload.timeout` 遠大於前者即沒有此情形).
- 已知界限:hapi 解析本體之前(驗證方案之 `authenticate`,或在 `attach` 後註冊之 `onPreAuth`)自行讀取 `req.raw.req` 者,受本體時限約束而可能中斷慢速上傳;無法分辨是使用端在讀取還是 hapi 在丟棄,改法見 README〈界限〉第 20 點.
- 其餘規則皆已套.刻意不套者見規則帳本 R6 之表(物件形式之處理函數、驗證規則物件、伺服器層之預設驗證函數、使用端自己之 `server.ext`).
- 界限見 README〈界限〉.
- hapi 升版時須重跑全部測試:出口改寫 `response.source`、`pre[0]` 之位置、特殊路由之流程、`req.mime` 之賦值時機與 `GET`、`HEAD` 不讀本體(規則 R9)、回覆物件之 `_error` 皆依賴 hapi 之現行行為(現行依據為 `@hapi/hapi` 21.4.14).

## 最近一次驗證

- 版本:1.0.1(首次發布,2026-12-24).

- 執行環境:Windows、Node 26.沒有在 Linux 上實跑.
- `src` 38 檔、測試 13 檔(含真瀏覽器之 `e2e-origin`).發布前以 `npm test` 整套執行且全數通過;`api-body` 有兩案曾於負載高時偶發失敗,皆為測試自己之時限過緊,已放寬(neither ends nor gives content-length 一案放寬後單獨連跑 10 次皆通過;ended by requestTimeout of the listener 一案之兩個計時起點原只差 100 毫秒,已改為 1,700 毫秒).
- 對抗審查七輪,程式修正皆已完成;第三輪起各項皆有測試,並以「改回修正前」證明該測試會失敗.
- 機械變異:前兩輪對 `src` 執行,存活者皆已補案或推演為等價;「被殺」數含少數誤判,複驗作法見 `sgud/exp/experience.md`〈二、測試〉.其後只驗各項修正,沒有重跑機械變異.
- 未提供之行為(已知,不修):型別為 hapi 不認得而路由沒有 `payload.allow` 者,收完本體才判定 415,`payload.timeout: false` 時此段不限時;`response.failAction` 不受 `options.timeout.server` 限制(hapi 之行為).
