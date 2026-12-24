/**
 * 判斷請求是否落在hapi自己之特殊路由(未知路徑、CORS預檢), 或尚未比對路由
 *
 * @param {Object} req 輸入hapi之request物件
 * @returns {Boolean} 回傳判斷布林值
 */
function isSpecial(req) {
    return req.route.method === '_special'
}


export default isSpecial
