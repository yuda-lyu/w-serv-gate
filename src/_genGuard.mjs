import crypto from 'crypto'
import askCheck from './_askCheck.mjs'
import isOver from './_isOver.mjs'
import judgeSource from './_judgeSource.mjs'
import judgeStreamBody from './_judgeStreamBody.mjs'
import readCheckReply from './_readCheckReply.mjs'
import readToken from './_readToken.mjs'


//toDigest, 權杖之SHA-256, 使比對兩邊等長
let toDigest = (text) => {
    return crypto.createHash('sha256').update(text, 'utf8').digest()
}


//stopOver, 等候檢查函數期間請求已結束(請求端離開, 或options.timeout.server到期)之處置: 通過者照常返回, 沒有通過者以takeover返回, 使排在後面之onPreAuth不執行
//hapi會以所得之回覆取代req.response, 故回覆已交出者(可能正在送出)交還目前之回覆, 否則resultOf與實際送出者不同
let stopOver = (req, h, { ok }, { released }) => {
    if (ok === true) {
        return h.continue
    }
    let res = released === null ? h.response('') : req.response
    return res.isBoom ? res : res.takeover()
}


/**
 * 產生路由之關卡函數(掛於路由層之onPreAuth, 早於hapi讀本體)
 *
 * 依序: 路由沒有被gate.route拒絕 → 來源 → 路由之gate.check, 沒有者為opt.token或opt.verify → opt.can → 串流路由之標頭 → 設本體時限 → 記為已放行; 任一步不通過或拋錯皆回覆失敗, 不讀本體
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Object} ctx.cfg 輸入選項讀取結果物件
 * @param {Object} ctx.policy 輸入來源規則物件
 * @param {Function} ctx.stateOf 輸入取得請求狀態之函數
 * @param {Object} ctx.bodyTimer 輸入本體時限操作物件
 * @param {Function} ctx.deny 輸入拒絕函數
 * @param {Function} ctx.isRefused 輸入判斷請求是否落在gate.route已拒絕而hapi仍註冊之路由之函數
 * @returns {Function} 回傳函數(decl) => (req, h) => hapi之回覆或h.continue; decl為路由之宣告物件{ gate }, 放行時記於請求狀態之passed
 */
function genGuard({ cfg, policy, stateOf, bodyTimer, deny, isRefused }) {
    let digest = cfg.token === null ? null : toDigest(cfg.token)

    //genArg, 交給檢查函數之引數, 每次新建, 使前一個檢查函數之改寫不影響後一個
    let genArg = (req) => {
        return { token: readToken(req, cfg.tokenHeader), method: req.method.toUpperCase(), path: req.route.path, req }
    }

    //verify, 是否為可使用者
    let verify = async (req) => {
        if (cfg.usePublic) {
            return { ok: true }
        }
        let arg = genArg(req)
        if (digest === null) {
            return askCheck('verify', cfg.verify, arg, cfg.checkTimeoutMs)
        }
        let ok = crypto.timingSafeEqual(toDigest(arg.token), digest)
        return { ok, reasonCode: arg.token === '' ? 'noToken' : 'wrongToken' }
    }

    return (decl) => async (req, h) => {
        let { gate } = decl
        let state = stateOf(req)
        try {
            if (isRefused(req)) {
                return deny(req, h, 'undeclared', { reasonCode: 'routeRefused', byServer: true })
            }

            let kind = judgeSource(policy, req)
            if (kind !== '') {
                return deny(req, h, kind, { reasonCode: 'notAllowed' })
            }

            if (gate !== 'public') {
                let r = gate.check === undefined ? await verify(req) : await askCheck('check', gate.check, genArg(req), cfg.checkTimeoutMs, readCheckReply)
                if (isOver(req, state)) {
                    return stopOver(req, h, r, state)
                }
                if (r.ok !== true) {
                    return deny(req, h, 'unauthorized', r)
                }
            }

            if (gate.can !== undefined) {
                let r = await askCheck('can', cfg.can, { name: gate.can, ...genArg(req) }, cfg.checkTimeoutMs)
                if (isOver(req, state)) {
                    return stopOver(req, h, r, state)
                }
                if (r.ok !== true) {
                    return deny(req, h, 'forbidden', { ...r, can: gate.can })
                }
            }

            kind = judgeStreamBody(req)
            if (kind !== '') {
                return deny(req, h, kind, { reasonCode: 'badHeaders' })
            }

            bodyTimer.startRoute(req)
            state.passed = decl
            let pipe = req.raw.res.stream || req.raw.res //HEAD之HTTP/2, 請求端離開時raw.res不發close
            pipe.once('close', () => {
                state.closedWith = req.response
            })
            return h.continue
        }
        catch (err) {
            return deny(req, h, 'unauthorized', { reasonCode: 'gateThrew', err, byServer: true })
        }
    }
}


export default genGuard
