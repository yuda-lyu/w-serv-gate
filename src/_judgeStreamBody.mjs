/**
 * 判定串流路由(payload.output為'stream')之請求標頭是否可接受
 *
 * hapi對串流只看content-length標頭, 不計實際收到之大小, 故有本體而沒有content-length者不收; 解壓後之大小同樣無法得知, 故不收content-encoding(payload.parse為false者hapi不解壓, 照收)
 *
 * @param {Object} req 輸入hapi之request物件
 * @returns {String} 回傳空字串為可接受, 否則為失敗種類'lengthRequired'或'badMediaType'
 */
function judgeStreamBody(req) {
    let payload = req.route.settings.payload //GET路由為null
    if (!payload || payload.output !== 'stream' || req.method === 'get' || req.method === 'head') {
        return ''
    }

    //hasBody, HTTP/2沒有transfer-encoding標頭, 改看標頭送出時串流是否已結束
    let { stream } = req.raw.req
    let hasBody = req.headers['transfer-encoding'] !== undefined || (stream !== undefined && !stream.endAfterHeaders)
    if (hasBody && req.headers['content-length'] === undefined) {
        return 'lengthRequired'
    }

    if (payload.parse !== false && req.headers['content-encoding'] !== undefined) {
        return 'badMediaType'
    }
    return ''
}


export default judgeStreamBody
