import failKinds from './_failKinds.mjs'
import failOfStatus from './_failOfStatus.mjs'
import isBadPreflight from './_isBadPreflight.mjs'
import isHostRefused from './_isHostRefused.mjs'
import isOver from './_isOver.mjs'
import isSpecial from './_isSpecial.mjs'
import keepClose from './_keepClose.mjs'
import { isLate } from './_keepReply.mjs'
import readBoom from './_readBoom.mjs'
import toSafeError from './_toSafeError.mjs'


/**
 * 產生錯誤出口與其相關函數
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Function} ctx.stateOf 輸入取得請求狀態之函數
 * @param {Function} ctx.report 輸入紀錄函數
 * @param {Function} ctx.reply 輸入失敗回覆函數
 * @param {WeakMap} ctx.fails 輸入genFail所建錯誤至其對外內容之對照
 * @returns {Object} 回傳物件{ deny, throwError, stopError, outlet, watchOnly, afterSend, resultOf }
 */
function genOutlet({ stateOf, report, reply, fails }) {

    //deny, 關卡自己決定之失敗: 記錄後回覆; 回覆已先行交出者(使用端先註冊之非同步onPreAuth進行中), 此失敗不採用, 亦不記錄
    //own為路由之檢查函數所給之回覆{ status, text, headers }, 取代固定之狀態碼與本體
    let deny = (req, h, kind, { reasonCode, err, byServer = false, can, reply: own = {} }) => {
        if (isLate(req)) {
            return h.response('').takeover()
        }
        let { headers, ...rest } = own
        let fail = { kind, ...failKinds[kind], can, ...rest }
        report(req, { ...fail, reasonCode, err, byServer })
        return reply(req, h, fail, headers)
    }

    //isTimeUp, 503是否為options.timeout.server到期所得; 計時器可能較時鐘早數毫秒觸發; 請求已結束者以結束之時刻計, 不受其後之onPostResponse影響
    let isTimeUp = (req, status) => {
        let limit = req.route.settings.timeout.server
        let now = req.info.completed || Date.now()
        return status === 503 && limit > 0 && now - req.info.received > limit - 5
    }

    //readFail, 例外所對應之失敗{ fail, headers, log }: fail為對外內容, log為紀錄所需者; 例外之文字只進紀錄
    let readFail = (req, err) => {
        let { status, headers, cause } = readBoom(err)
        let own = fails.get(err) || fails.get(cause) //cause: 已凍結者由toHapiError包成新例外
        if (own !== undefined) {
            return { fail: own, headers: {}, log: { ...own, reasonCode: 'genFail', err: own.cause, byServer: own.status >= 500 } }
        }

        let fail = failOfStatus(status)
        let byServer = fail.status >= 500
        let detail = byServer ? cause : toSafeError(err)
        return { fail, headers, log: { ...fail, reasonCode: isTimeUp(req, status) ? 'serverTimeout' : 'thrown', err: cause, detail, byServer } }
    }

    //replyFail, 例外改為固定回覆
    let replyFail = (req, h, err) => {
        let { fail, headers, log } = readFail(req, err)
        if (fail.status === 400 && isSpecial(req) && !stateOf(req).entered && isHostRefused(req)) {
            return deny(req, h, 'badHost', { reasonCode: 'hapiRefused' })
        }
        if (fail.kind === 'handlerError' && isBadPreflight(req)) { //hapi之例外訊息含請求之路徑, 不交給紀錄
            return deny(req, h, 'badRequest', { reasonCode: 'badPath' })
        }
        report(req, log)
        return reply(req, h, fail, headers)
    }

    //replyError, 例外之回覆, 連線是否關閉依該例外
    let replyError = (req, h, err) => {
        return keepClose(req, err, replyFail(req, h, err))
    }

    //reportLate, 請求結束後才得到之例外: hapi不再理會, 只記錄
    let reportLate = (req, err) => {
        report(req, { ...readFail(req, err).log, reasonCode: 'thrownLate' })
    }

    //throwError, 使用端函數失敗之處置: 拋出後由hapi交給onPreResponse
    let throwError = (req, h, err) => {
        if (isOver(req, stateOf(req))) {
            reportLate(req, err)
        }
        throw err
    }

    //stopError, pre之failAction失敗之處置: hapi不理會其所拋之例外而照樣執行處理函數, 故直接回覆
    //請求端離開而處理函數階段尚未結束者(req.active()為false), hapi不執行onPreResponse即結束, 原例外只能於此記錄
    let stopError = (req, h, err) => {
        if (isOver(req, stateOf(req)) || !req.active()) {
            reportLate(req, err)
            return h.response('').takeover()
        }
        return replyError(req, h, err)
    }

    //reportUnsent, 記錄送出失敗
    let reportUnsent = (req, err) => {
        let detail = readBoom(err).status >= 500 ? err : toSafeError(err)
        report(req, { kind: 'sendFailed', status: 500, reasonCode: 'notSent', err, detail, byServer: true })
    }

    //watchStream, 回覆串流未讀完即關閉或出錯者主動中斷: hapi會正常結束回覆(HTTP/2含出錯)而使請求端把不完整之內容當成完整; 開始輸送前即出錯者(如加密cookie或非同步之onPreResponse尚未完成), hapi則不回覆而使請求懸置
    //hasLate, 其後是否會執行afterSend(出錯者由其記錄); 不會者, 出錯時於此記錄
    let watchStream = (req, res, hasLate) => {
        let src = res.source
        let raw = req.raw.res

        //isIdle, 此串流是否已與回覆無關: 內容已讀完、回覆或請求已結束, 或回覆已由使用端之onPreResponse換成別的內容, 或不送本體
        //同一串流重新包裝成新回覆者仍為此串流, 故比對串流而不比對回覆物件, 狀態碼亦取自目前之回覆
        let isIdle = () => {
            let now = req.response
            return src.readableEnded || raw.destroyed || raw.writableEnded || req.info.completed > 0 || !now || now.source !== src || req.method === 'head' || [204, 304].includes(now.statusCode)
        }

        let cut = () => {
            if (raw.stream === undefined) {
                raw.destroy()
            }
            else {
                raw.stream.destroy(new Error('the reply is not complete')) //以INTERNAL_ERROR(RFC 9113第7節)關閉, 請求端據此得知內容不完整; HTTP/2之raw.destroy()等於正常結束, 而raw.stream.close於標頭送出前可能仍為正常結束
            }
        }

        src.once('error', (err) => {
            if (!isIdle()) {
                stateOf(req).broken = src.errored instanceof Error ? src.errored : err //中斷後hapi以為是請求端離開而不理會此錯誤, 故自行記下; err可能為holdStream另建者, errored為原例外
                if (!hasLate) {
                    reportUnsent(req, stateOf(req).broken)
                    stateOf(req).kind = 'sendFailed' //其後仍可能比對到關卡之路由而執行afterSend, 使其不再記錄
                }
                cut()
            }
        })
        src.once('close', () => {
            if (src.errored || stateOf(req).broken !== null || isIdle()) { //以emit出錯後才關閉者沒有errored
                return
            }
            stateOf(req).kind = 'sendFailed'
            report(req, { kind: 'sendFailed', status: req.response.statusCode, reasonCode: 'streamClosed', byServer: true })
            cut()
        })
    }

    //checkStream, 檢查並監看回覆串流, 已結束者改為固定回覆; 可以送出者回傳h.continue
    let checkStream = (req, h, hasLate) => {
        let res = req.response
        let src = res.source
        if (src.errored || src.destroyed || src.readableEnded) {
            return deny(req, h, 'badResponse', { reasonCode: 'streamEnded', err: src.errored || undefined, byServer: true })
        }
        watchStream(req, res, hasLate)
        return h.continue
    }

    //watchOnly, 不屬任何路由之回覆串流(自建模式之使用端以onRequest回覆者): 只檢查與監看
    let watchOnly = (req, h) => {
        return checkStream(req, h, false)
    }

    //outlet, 掛於onPreResponse: 錯誤改為固定回覆, 物件於此序列化, 檢查串流
    let outlet = (req, h) => {
        let res = req.response
        if (stateOf(req).isExpired) { //已記錄並中斷連線
            return h.continue
        }
        if (res.isBoom) {
            return replyError(req, h, res)
        }

        if (res.variety === 'stream') {
            let r = checkStream(req, h, true)
            if (r !== h.continue) {
                return r
            }
        }
        else if (res.variety === 'plain' && res.source !== null && typeof res.source !== 'string') {
            try {
                let base = req.route.settings.json
                let { replacer = base.replacer, space = base.space, suffix = base.suffix } = res.settings.stringify || {}
                let text = JSON.stringify(res.source, replacer, space)
                if (text === undefined) {
                    throw new Error('the reply is not serializable to JSON')
                }
                //只序列化一次: hapi再序列化一次時可能得到不同結果
                res.source = text + (suffix || '')
                res.settings.stringify = null
            }
            catch (err) {
                return deny(req, h, 'badResponse', { reasonCode: 'notSerializable', err, byServer: true })
            }
        }

        stateOf(req).released = res
        return h.continue
    }

    //statusOf, 目前回覆之狀態碼, 沒有回覆為0
    let statusOf = (req) => {
        if (stateOf(req).broken !== null) {
            return 500 //與HTTP/1.1相同
        }
        let res = req.response || {}
        return (res.isBoom ? res.output.statusCode : res.statusCode) || 0
    }

    //leftStatus, hapi表示請求端離開之狀態碼
    let leftStatus = (req) => {
        return req.route.settings.response.disconnectStatusCode
    }

    //isUnsent, 請求是否已結束而回覆沒有送完
    let isUnsent = (req) => {
        return req.info.completed > 0 && req.info.responded === 0
    }

    //isCut, 回覆是否於標頭送出後因例外而中斷: 例外之狀態碼沒有送出, 不論4xx或5xx皆為送不完
    //須看是否送完: 回覆交出後hapi才得之例外(如本體逾payload.timeout之408)亦會取代目前之回覆, 而實際送出者沒有受影響
    //連線先斷而其後才得之例外不是(處理函數等自行以raw.res送出一部分, 請求端離開後才拋錯): 送出中出錯者, hapi先換上例外, 其後連線才關閉
    let isCut = (req) => {
        let res = req.response || {}
        let { closedWith } = stateOf(req)
        return Boolean(res.isBoom) && req.raw.res.headersSent && isUnsent(req) && (closedWith === undefined || closedWith === res)
    }

    //isTaken, 使用端是否自行接手(回傳h.abandon或h.close, 目前之回覆為symbol), 且其回覆已送完或仍可送出
    //HTTP/2之串流: 請求端離開時Node代為結束, writableFinished亦為true, 以aborted分辨; HEAD者一開始即為已結束, 以headersSent分辨
    let isTaken = (req) => {
        let raw = req.raw.res
        let pipe = raw.stream || raw //HTTP/1.1沒有stream
        return typeof req.response === 'symbol' && (!pipe.destroyed || (raw.headersSent && pipe.writableFinished && !pipe.aborted))
    }

    //isLeft, 請求端是否於回覆送完之前離開
    let isLeft = (req) => {
        let { passed, released } = stateOf(req)
        let res = req.response || {}

        //isFailed, 目前之回覆是否表示送出失敗: 出口之後hapi換成500以上之例外, 或標頭已送出後才出錯(不論是否經過出口: attach之前註冊之onPreResponse可以takeover換成別的串流)
        //其餘不論是否為出口所交出者: 使用端於出口之後之onPreResponse可換成別的內容, 或重新包裝同一內容
        let isFailed = res.isBoom && ((released !== null && res.output.statusCode >= 500) || isCut(req))

        //已放行而沒有送完即結束: 本體收完後請求端才離開者, hapi等處理函數完成後直接結束, 不執行onPreResponse; 於出口之後之非同步onPreResponse期間離開者亦同
        //responded大於0者回覆已送完: attach之前註冊之onPreResponse自行接手回覆者, 亦不經過出口
        if (passed !== null && !isTaken(req) && !isFailed && isUnsent(req)) {
            return true
        }

        //hapi自己以Boom表示離開; 已送出之失敗, 其回覆不是Boom
        return Boolean(res.isBoom) && statusOf(req) === leftStatus(req)
    }

    //lateKind, 出口之後才發生之失敗(標頭值不合法、串流出錯、請求端離開), 沒有為空字串
    //先判請求端離開: disconnectStatusCode可設為500以上, 只看狀態碼會與送出失敗混淆
    let lateKind = (req) => {
        let { kind, passed, released, broken } = stateOf(req)
        if (broken !== null) {
            return 'sendFailed'
        }
        if (isLeft(req)) {
            return kind === '' ? 'aborted' : ''
        }
        //只看狀態碼會把使用端之onPreResponse自行換成之5xx當成送出失敗, 故另看是否由例外產生(hapi送出例外時, 新回覆以_error保留該例外)
        let res = req.response || {}
        let isThrown = Boolean(res.isBoom || res._error)
        let isOurs = passed !== null || released !== null //別人之路由與selfGuarded者不判
        return isOurs && res !== released && isThrown && ((released !== null && statusOf(req) >= 500) || isCut(req)) ? 'sendFailed' : ''
    }

    //afterSend, 掛於onPostResponse: 出口之後才失敗者於此記錄(串流提早關閉者已由watchStream記過)
    let afterSend = (req) => {
        let kind = stateOf(req).kind === 'sendFailed' ? '' : lateKind(req)
        let res = req.response
        if (kind === 'sendFailed') {
            reportUnsent(req, stateOf(req).broken || (res.isBoom ? res : res._error))
        }
        else if (kind === 'aborted') {
            //處理函數所拋之例外, 沒有經過出口, 故另行記錄; 離開後timeout.server到期之503由hapi產生, 不是例外
            let status = statusOf(req)
            if (res.isBoom && status !== leftStatus(req) && !isTimeUp(req, status)) {
                reportLate(req, res)
            }
            report(req, { kind, status: leftStatus(req), reasonCode: 'connectionEnded', byServer: false })
        }
    }

    //resultOf, 本請求之結果; hapi之response事件早於onPostResponse, 故當場計算而不依賴afterSend
    let resultOf = (req) => {
        let kind = lateKind(req)
        let status = statusOf(req)
        if (kind === 'aborted' || stateOf(req).isExpired) {
            status = leftStatus(req)
        }
        else if (kind === 'sendFailed') {
            status = Math.max(status, 500) //標頭已送出後之4xx沒有送出
        }
        return { kind: kind || stateOf(req).kind, status }
    }

    return { deny, throwError, stopError, outlet, watchOnly, afterSend, resultOf }
}


export default genOutlet
