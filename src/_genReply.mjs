import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import pm2resolve from 'wsemi/src/pm2resolve.mjs'
import isSpecial from './_isSpecial.mjs'
import judgeSource from './_judgeSource.mjs'
import { afterSteps } from './_keepReply.mjs'


//NO_ERROR, HTTP/2正常關閉串流之代碼(RFC 9113第7節)
let NO_ERROR = 0


//toText, 序列化為JSON文字; 不是純物件或無法序列化者拋錯
let toText = (v) => {
    if (!isPlainObj(v)) {
        pm2resolve(async () => v)() //回傳Promise者不採用, 其reject不可成為未處理之rejection; 經async函數交回者, 改了型別標籤之Promise亦收得到
        throw new Error('must be a plain object')
    }
    let text = JSON.stringify(v)
    if (text === undefined) {
        throw new Error('must be serializable to JSON')
    }
    return text
}


/**
 * 產生失敗回覆之函數: 全部失敗之本體只在此產生
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Object} ctx.cfg 輸入選項讀取結果物件
 * @param {Object} ctx.policy 輸入來源規則物件
 * @param {Function} ctx.stateOf 輸入取得請求狀態之函數
 * @param {Function} ctx.report 輸入紀錄函數
 * @param {Function} ctx.isOwn 輸入判斷請求是否落在gate.route所註冊之路由之函數
 * @returns {Function} 回傳函數(req, h, fail, headers) => hapi之回覆物件; fail為{ kind, status, msg, can, data }, headers為要附加之標頭物件
 */
function genReply({ cfg, policy, stateOf, report, isOwn }) {

    //genText, 依序試opt.toReply、內建形狀、內建形狀去除data, 前者不能用時記錄並改用後者
    let genText = (req, { kind, status, msg, can = '', data = {} }) => {
        let base = { err: msg, code: kind }
        if (cfg.toReply !== null) {
            try {
                return toText(cfg.toReply({ kind, status, msg, can, data }))
            }
            catch (err) {
                report(req, { kind, status, reasonCode: 'toReplyFailed', err, byServer: true })
            }
        }
        try {
            return toText(Object.keys(data).length > 0 ? { ...base, data } : base)
        }
        catch (err) {
            report(req, { kind, status, reasonCode: 'dataNotSerializable', err, byServer: true })
            return toText(base)
        }
    }

    //setCredentials, 伺服器層之routes.cors設credentials者, 補上hapi於一般路由所給之兩個標頭: 缺第一個時, 瀏覽器不把帶憑證之請求之回覆交給網頁
    let setCredentials = (req, res) => {
        let { cors } = req.server.settings.routes
        if (cors && cors.credentials) {
            res.header('access-control-allow-credentials', 'true')
            let names = [...cors.exposedHeaders, ...cors.additionalExposedHeaders].join(',')
            if (names !== '') { //與hapi相同, 清單為空時不給
                res.header('access-control-expose-headers', names)
            }
        }
    }

    //setCors, 未知路徑與預檢不屬任何路由; 允許之來源須加上CORS標頭, 否則瀏覽器讀不到失敗內容
    let setCors = (req, res) => {
        if (!policy.external && !isOwn(req)) {
            //自建伺服器之來源只由opt.allowedOrigins決定: 伺服器層有routes.cors時, hapi會對被拒之來源也加上CORS標頭, 故告知hapi來源不相符
            req.info.cors = { isOriginMatch: false }
        }
        let { origin } = req.headers
        let { origins } = policy
        if (!isSpecial(req) || origin === undefined || origins === null || judgeSource(policy, req) !== '') {
            return
        }
        if (origins === '*' || origins.includes(origin)) {
            res.header('access-control-allow-origin', origin)
            res.vary('origin')
            setCredentials(req, res)
        }
    }

    //endStream, HTTP/2而本體尚未收完者, 回覆送完即關閉串流: 請求端不結束請求時, 串流會一直留著, response事件亦不觸發
    let endStream = (req) => {
        let { req: src, res: { stream } } = req.raw //HTTP/1.1沒有stream
        if (stream !== undefined && src.complete === false) {
            stream.once('finish', () => {
                stream.close(NO_ERROR)
                afterSteps(req, () => { //處理步驟進行中者可能尚未開始讀取
                    if (['data', 'readable'].every((k) => src.listenerCount(k) === 0)) { //沒有人讀取者不會自行銷毀; 有人讀取者(含使用端函數)讀到結尾即銷毀, 不可使其讀取出錯
                        stream.destroy()
                    }
                })
            })
        }
    }

    return (req, h, fail, headers = {}) => {
        stateOf(req).kind = fail.kind
        let res = h.response(genText(req, fail)).code(fail.status).type('application/json')
        for (let [k, v] of Object.entries(headers)) {
            res.header(k, v)
        }
        if (fail.status === 401 && cfg.tokenHeader === 'authorization') {
            res.header('www-authenticate', 'Bearer')
        }
        setCors(req, res)
        endStream(req)
        stateOf(req).released = res
        return res.takeover()
    }
}


export default genReply
