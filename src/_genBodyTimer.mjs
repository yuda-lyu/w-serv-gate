import isSpecial from './_isSpecial.mjs'


//MAX_MS, setTimeout之上限; 超過者Node改為1毫秒
let MAX_MS = 2147483647


//HTTP/2關閉串流之代碼(RFC 9113第7節)
let NO_ERROR = 0
let CANCEL = 8


/**
 * 產生本體時限之計時器操作
 *
 * hapi對讀取失敗之請求會先把剩下之本體收完才回覆, 而收完沒有時限; 只送標頭與幾個位元組就停住之請求會一直占用連線, 故到期而本體未收完者中斷
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Function} ctx.stateOf 輸入取得請求狀態之函數
 * @param {Object} ctx.limits 輸入時限物件{ grace, special, discard }, 毫秒
 * @param {Function} ctx.report 輸入紀錄函數
 * @returns {Object} 回傳物件{ startSpecial, startRoute, clear }
 */
function genBodyTimer({ stateOf, limits, report }) {

    let clear = (req) => {
        clearTimeout(stateOf(req).timer)
    }

    let start = (req, ms, onTime) => {
        let state = stateOf(req)
        if (state.timer === null) {
            //回覆送完或連線中斷即不再需要; server.inject之回覆只有finish而沒有close
            req.raw.res.once('finish', () => clear(req))
            req.raw.res.once('close', () => clear(req))
        }
        clear(req)
        state.timer = setTimeout(() => {
            if (req.raw.req.complete === false) { //server.inject之請求沒有complete, 視為已收完
                onTime()
            }
        }, Math.min(ms, MAX_MS))
    }

    //cut, 到期之處置: 尚未回覆者先記錄, 再中斷連線(HTTP/2為關閉該串流)
    let cut = (req) => {
        let { stream } = req.raw.res //HTTP/1.1沒有stream
        if (stream !== undefined && (stateOf(req).isDraining || isSpecial(req))) {
            //HTTP/2而hapi正在丟棄本體: 停止接收即使hapi送出原本之失敗(由出口記錄), 送完才關閉串流, 否則請求端不結束時串流會一直留著
            stream.once('finish', () => stream.close(NO_ERROR))
            req.raw.req.destroy()
            return
        }
        if (stateOf(req).released === null) { //已交出回覆者, 其結果已定
            stateOf(req).isExpired = true
            stateOf(req).kind = 'bodyTimeout'
            report(req, {
                kind: 'bodyTimeout',
                status: req.route.settings.response.disconnectStatusCode,
                reason: 'the body is not received in time',
                byServer: false,
            })
        }
        if (stream === undefined) {
            req.raw.req.destroy()
        }
        else {
            stream.close(CANCEL)
        }
    }

    //startSpecial, 於onRequest時尚未比對路由, 故先對每個請求起算; 到期時仍未比對(使用端之onRequest尚未完成)者重新起算, 已比對到路由者由startRoute處理
    let startSpecial = (req) => {
        start(req, limits.special, () => {
            if (req.params === null) {
                startSpecial(req)
            }
            else if (isSpecial(req)) {
                cut(req)
            }
        })
    }

    //startRoute, 於通過驗證後設定: hapi開始讀本體(掛上data監聽)或開始丟棄本體(掛上readable監聽)時才起算, 不計入使用端函數之等待
    //本體是否已交給路由: 處理函數與pre以handed判斷; 更早之擴充點(onPostAuth、onPreHandler)可能已在讀, 而以for await讀者所掛監聽與hapi之丟棄相同, 故另看req.mime: hapi於解析本體之階段結束後才填入(文字), 之前為null
    //不可看req.payload: 使用端可於任何時候改寫它, 於讀本體之前先設者, hapi會丟棄本體而沒有時限
    let startRoute = (req) => {
        if (['get', 'head'].includes(req.method)) { //hapi不讀亦不丟棄其本體, 故讀者必為使用端(method為GET或*之路由)
            return
        }
        let { timeout, output } = req.route.settings.payload || {} //GET路由為null
        let ms = timeout > 0 ? timeout + limits.grace : limits.discard
        let isWhole = timeout > 0 && output !== 'stream' //串流路由之讀取由處理函數負責, timeout為false者讀取不限時, 兩者只限丟棄
        let isStarted = false
        req.raw.req.on('newListener', (name) => {
            if (stateOf(req).handed || typeof req.mime === 'string') { //本體已交給路由
                return
            }
            if (name === 'readable') {
                stateOf(req).isDraining = true
            }
            if (!isStarted && (name === 'readable' || (name === 'data' && isWhole))) {
                isStarted = true
                start(req, ms, () => cut(req))
            }
        })
    }

    return { startSpecial, startRoute, clear }
}


export default genBodyTimer
