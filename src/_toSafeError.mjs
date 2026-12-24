//SOURCES, hapi所驗證之輸入
let SOURCES = ['headers', 'params', 'query', 'payload', 'state']


//read, 執行fun取值, 拋錯或不是字串者為空字串
let read = (fun) => {
    try {
        let v = fun()
        return typeof v === 'string' ? v : ''
    }
    catch (err) {
        return ''
    }
}


/**
 * 由4xx之例外建立可交給紀錄之錯誤物件: 只含已知不帶請求內容之欄位name、message、code與stack
 *
 * hapi與其解析器於例外上另附請求之內容(cookie之header、states、data, 網址之input, 本體之raw, 驗證錯誤之details等), 種類隨版本而異, 故不逐一刪除, 而是只取上列四項
 *
 * @param {*} err 輸入例外物件
 * @returns {Error} 回傳新建之錯誤物件
 */
function toSafeError(err) {
    let message = read(() => err.message)
    let name = read(() => err.name)
    name = /^\w{1,64}$/.test(name) ? name : 'Error'

    //code, 只取錯誤代碼之寫法(如ERR_INVALID_URL)
    let code = read(() => err.code)

    //frames, 呼叫位置; stack之首段為建立當時之訊息, 與現在之訊息不同者不取
    let head = `${name}: ${message}\n`
    let stack = read(() => err.stack)
    let frames = stack.startsWith(head) ? stack.slice(head.length).split('\n').filter((v) => /^ {4}at /.test(v)) : []

    //source, 驗證輸入之錯誤(含failAction所得者), 其message可能含輸入之值, 改用hapi之固定文字
    let source = read(() => err.output.payload.validation.source)
    let text = SOURCES.includes(source) ? `Invalid request ${source} input` : message

    let r = new Error(text)
    r.stack = [`${name}: ${text}`, ...frames].join('\n')
    Object.defineProperty(r, 'name', { value: name, configurable: true, writable: true })
    if (/^[A-Z][A-Z0-9_]{0,63}$/.test(code)) {
        r.code = code
    }
    return r
}


export default toSafeError
