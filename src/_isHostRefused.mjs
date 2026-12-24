import parseHost from './_parseHost.mjs'


/**
 * 判斷hapi以400擋下而未到關卡onRequest之請求是否因Host而起
 *
 * hapi於任何擴充點之前檢查Host: 格式不合, 或HTTP/2之Host與:authority不一致者皆回400; 網址不合、路徑參數解碼失敗等其他400皆於onRequest之後, 不經本函數
 *
 * @param {Object} req 輸入hapi之request物件
 * @returns {Boolean} 回傳判斷布林值
 */
function isHostRefused(req) {
    let authority = req.headers[':authority']
    let { host = authority } = req.headers
    if (parseHost(host) === null) {
        return true
    }
    return authority !== undefined && authority.toLowerCase() !== host.toLowerCase()
}


export default isHostRefused
