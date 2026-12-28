import isSpecial from './_isSpecial.mjs'
import nameRoute from './_nameRoute.mjs'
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


/**
 * 產生失敗之紀錄函數
 *
 * 沒有opt.funLog時只記屬伺服器端之問題, 以免請求端造成之拒絕灌滿主控台; 摘要只含種類、原因、狀態碼與路由樣板; 例外之data為hapi之請求或回覆物件者, 只交出其安全欄位
 *
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Object} ctx.cfg 輸入選項讀取結果物件
 * @param {Function} ctx.diag 輸入wsemi之getDiag所建紀錄函數
 * @returns {Function} 回傳函數(req, { kind, reason, status, err, detail, byServer }) => undefined; err供摘要取錯誤類型與代碼, detail為交給opt.funLog之錯誤(預設為err)
 */
function genReport({ cfg, diag }) {
    return (req, { kind, reason, status, err, detail = err, byServer }) => {
        if (!byServer && cfg.funLog === null) {
            return
        }
        let route = isSpecial(req) ? '(no route)' : nameRoute(req.route)
        let hasErr = err !== undefined
        let safe = { kind, reason, status, route, ...(hasErr ? diag.brief(err) : {}) }
        let getDetail = () => hasHapiData(detail) ? toSafeError(detail) : detail
        diag(`[${cfg.tag}] request failed`, safe, hasErr ? getDetail : undefined, 'error')
    }
}


export default genReport
