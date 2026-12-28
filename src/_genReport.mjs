import isSpecial from './_isSpecial.mjs'
import nameRoute from './_nameRoute.mjs'
import reasons from './_reasons.mjs'
import toSafeError from './_toSafeError.mjs'


//hasHapiData, 例外之data是否為hapi之請求物件或回覆物件(由兩者皆可取得整個請求, 含標頭與網址); hapi表示離開或送出失敗之例外, 其data即為回覆物件
let hasHapiData = (err) => {
    try {
        let { data } = err
        let req = data.request || data //回覆物件之request為其請求
        return req.raw.req !== undefined
    }
    catch (e) { //沒有data, 或讀取即拋錯者
        return false
    }
}


//toDetail, 可交給紀錄之例外: data為hapi之請求或回覆物件者只交出其安全欄位
let toDetail = (err) => {
    return hasHapiData(err) ? toSafeError(err) : err
}


/**
 * 產生失敗之紀錄函數: 請求之失敗與非請求之失敗共用同一出口、標籤格式與遮罩
 *
 * 沒有opt.funLog時只記屬伺服器端之問題, 以免請求端造成之拒絕灌滿主控台; 摘要只含種類、原因與其代碼、狀態碼與路由樣板; 例外之data為hapi之請求或回覆物件者, 只交出其安全欄位
 * 沒有opt.funLog而opt.logDetail為true時, 主控台只輸出例外而不輸出摘要, 故將摘要與例外併為一個物件
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Object} ctx.cfg 輸入選項讀取結果物件
 * @param {Function} ctx.diag 輸入wsemi之getDiag所建紀錄函數
 * @returns {Object} 回傳物件{ report, reportTask }: report為函數(req, { kind, reasonCode, status, err, detail, byServer }) => undefined, reasonCode為_reasons之鍵, err供摘要取錯誤類型與代碼, detail為交給opt.funLog之錯誤(預設為err); reportTask為函數(kind, err) => undefined, 供與請求無關之失敗使用
 */
function genReport({ cfg, diag }) {

    let write = (label, safe, err, detail) => {
        let hasErr = err !== undefined
        let getDetail = () => cfg.funLog === null ? { ...safe, err: toDetail(detail) } : toDetail(detail)
        diag(`[${cfg.tag}] ${label}`, { ...safe, ...(hasErr ? diag.brief(err) : {}) }, hasErr ? getDetail : undefined, 'error')
    }

    let report = (req, { kind, reasonCode, status, err, detail = err, byServer }) => {
        if (!byServer && cfg.funLog === null) {
            return
        }
        let route = isSpecial(req) ? '(no route)' : nameRoute(req.route)
        write('request failed', { kind, reason: reasons[reasonCode], reasonCode, status, route }, err, detail)
    }

    let reportTask = (kind, err) => {
        write('task failed', { kind }, err, err)
    }

    return { report, reportTask }
}


export default genReport
