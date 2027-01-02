import pm2resolve from 'wsemi/src/pm2resolve.mjs'
import pmTimeout from 'wsemi/src/pmTimeout.mjs'


//isTimeout, 是否為pmTimeout之逾時錯誤; err為使用端所拋之任意值, 讀取可能拋錯
let isTimeout = (err, ms) => {
    try {
        return err.code === 'TIMEOUT' && err.timeout === ms
    }
    catch (e) {
        return false
    }
}


/**
 * 呼叫使用端之檢查函數(opt.verify、opt.can或路由之gate.check): 等候後恰為true才通過
 *
 * 拋錯、reject、逾時、回傳true以外之任何值皆為不通過; 本函數不拋錯亦不reject
 *
 * @param {String} name 輸入檢查函數名稱字串'verify'、'can'或'check', 為原因代碼之前綴
 * @param {Function} fun 輸入檢查函數
 * @param {Object} arg 輸入交給檢查函數之引數物件
 * @param {Number} ms 輸入時限毫秒整數; 同步函數執行中無法中斷, 時限對其無效
 * @param {Function} [readReply] 輸入讀取函數(結果) => 物件{ status, text, headers }或null, 未給則不接受回覆; 供gate.check以自己之內容回覆不通過者
 * @returns {Promise} 回傳Promise, resolve回傳物件{ ok, reasonCode, err, byServer, reply }: ok為是否通過, reasonCode為紀錄用之原因代碼(_reasons之鍵), err為例外, byServer為是否屬伺服器端之問題(明確回傳false或回覆者不是), reply為readReply所得之物件(沒有為undefined)
 */
async function askCheck(name, fun, arg, ms, readReply = () => null) {
    let r = await pm2resolve((a) => pmTimeout((async () => fun(a))(), ms))(arg)
    if (r.state !== 'success') {
        let reasonCode = isTimeout(r.msg, ms) ? `${name}Timeout` : `${name}Threw`
        return { ok: false, reasonCode, err: r.msg, byServer: true }
    }
    if (r.msg === true) {
        return { ok: true }
    }
    if (r.msg === false) {
        return { ok: false, reasonCode: `${name}False`, byServer: false }
    }
    let reply = readReply(r.msg)
    if (reply !== null) {
        return { ok: false, reasonCode: `${name}Reply`, byServer: false, reply }
    }
    return { ok: false, reasonCode: `${name}BadValue`, byServer: true }
}


export default askCheck
