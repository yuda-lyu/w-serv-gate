/**
 * 失敗種類表: 種類 → 狀態碼與對外之固定訊息
 *
 * 訊息寫死於此, 不取自例外, 亦不取自Node之狀態碼文字(其文字隨Node版本改變)
 */
let failKinds = Object.freeze({
    badRequest: { status: 400, msg: 'bad request' },
    unauthorized: { status: 401, msg: 'unauthorized' },
    forbidden: { status: 403, msg: 'forbidden' },
    badHost: { status: 403, msg: 'forbidden host' },
    badOrigin: { status: 403, msg: 'forbidden origin' },
    undeclared: { status: 403, msg: 'forbidden' },
    notFound: { status: 404, msg: 'not found' },
    bodyTimeout: { status: 408, msg: 'request timeout' },
    lengthRequired: { status: 411, msg: 'content-length is required' },
    bodyTooLarge: { status: 413, msg: 'payload too large' },
    badMediaType: { status: 415, msg: 'unsupported media type' },
    handlerError: { status: 500, msg: 'internal server error' },
    badResponse: { status: 500, msg: 'internal server error' },
    unavailable: { status: 503, msg: 'service unavailable' },
})


export default failKinds
