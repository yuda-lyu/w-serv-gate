import http from 'http'
import failKinds from './_failKinds.mjs'


//KIND_OF, 由hapi或使用端函數以例外表示之狀態碼所對應之種類; 不在表內之4xx為clientError, 其餘為handlerError
let KIND_OF = {
    400: 'badRequest',
    401: 'unauthorized',
    403: 'forbidden',
    404: 'notFound',
    408: 'bodyTimeout',
    411: 'lengthRequired',
    413: 'bodyTooLarge',
    415: 'badMediaType',
    503: 'unavailable',
}


/**
 * 由例外之狀態碼取得失敗內容
 *
 * @param {Number} status 輸入狀態碼整數
 * @returns {Object} 回傳失敗內容物件{ kind, status, msg }
 */
function failOfStatus(status) {
    let kind = KIND_OF[status]
    if (kind !== undefined) {
        return { kind, ...failKinds[kind] }
    }
    if (status >= 400 && status <= 499) {
        let msg = http.STATUS_CODES[status] || 'bad request'
        return { kind: 'clientError', status, msg: msg.toLowerCase() }
    }
    return { kind: 'handlerError', ...failKinds.handlerError }
}


export default failOfStatus
