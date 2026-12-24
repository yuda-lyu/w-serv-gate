import trim from 'lodash-es/trim.js'
import countHeader from './_countHeader.mjs'


//REG_BEARER, authorization標頭: 只接受Bearer(不分大小寫)加一個無空白之權杖
let REG_BEARER = /^Bearer[ \t]+([\x21-\x7e]+)[ \t]*$/i


//isRepeated, 權杖標頭是否重複; HTTP/2之請求端可將cookie拆成數個標頭送出, 接收端須以'; '接回(RFC 9113第8.2.3節), Node已接回, 不算重複
let isRepeated = (req, name) => {
    let isSplit = name === 'cookie' && req.raw.req.httpVersionMajor === 2
    return !isSplit && countHeader(req, name) > 1
}


/**
 * 讀取請求所帶之權杖
 *
 * authorization以外之標頭取整個值, 只去除頭尾之空格與Tab(HTTP所定之標頭空白): 其間可有空白與非ASCII字元, 如'Token abc'、'sid=a; lang=b'
 *
 * 不可用去除全部Unicode空白之函數: Node以latin1解讀標頭, 以UTF-8送出之文字其最後一個位元組可能恰為U+00A0或U+0085
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {String} tokenHeader 輸入權杖標頭名稱字串, 小寫
 * @returns {String} 回傳權杖字串; 沒有、格式不合或同一標頭出現兩次以上者(HTTP/2之cookie除外)為空字串
 */
function readToken(req, tokenHeader) {
    if (isRepeated(req, tokenHeader)) {
        return ''
    }
    let value = req.headers[tokenHeader]
    if (tokenHeader !== 'authorization') {
        return trim(value, ' \t')
    }
    let m = REG_BEARER.exec(value || '')
    return m === null ? '' : m[1]
}


export default readToken
