//isClosing, 例外之connection標頭是否恰為close; 讀取即拋錯者為否
let isClosing = (err) => {
    try {
        return Object.entries(err.output.headers).some(([k, v]) => k.toLowerCase() === 'connection' && v === 'close')
    }
    catch (e) {
        return false
    }
}


/**
 * 例外要求回覆後關閉連線(其connection標頭恰為close)者, 使回覆亦帶該標頭; HTTP/2沒有此標頭, 不帶
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {Object} err 輸入例外物件
 * @param {Object} res 輸入該例外所得之hapi回覆物件
 * @returns {Object} 回傳res
 */
function keepClose(req, err, res) {
    if (req.raw.res.stream === undefined && isClosing(err)) { //HTTP/1.1沒有stream
        res.header('connection', 'close')
    }
    return res
}


export default keepClose
