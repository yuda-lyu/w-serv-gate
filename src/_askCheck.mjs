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
 * 呼叫使用端之檢查函數(opt.verify或opt.can): 等候後恰為true才通過
 *
 * 拋錯、reject、逾時、回傳true以外之任何值皆為不通過; 本函數不拋錯亦不reject
 *
 * @param {String} name 輸入檢查函數名稱字串, 供紀錄用
 * @param {Function} fun 輸入檢查函數
 * @param {Object} arg 輸入交給檢查函數之引數物件
 * @param {Number} ms 輸入時限毫秒整數; 同步函數執行中無法中斷, 時限對其無效
 * @returns {Promise} 回傳Promise, resolve回傳物件{ ok, reason, err, byServer }: ok為是否通過, reason為紀錄用之原因, err為例外, byServer為是否屬伺服器端之問題(明確回傳false者不是)
 */
async function askCheck(name, fun, arg, ms) {
    let r = await pm2resolve((a) => pmTimeout(Promise.resolve(fun(a)), ms))(arg)
    if (r.state !== 'success') {
        let reason = isTimeout(r.msg, ms) ? `${name} is not finished in time` : `${name} threw`
        return { ok: false, reason, err: r.msg, byServer: true }
    }
    if (r.msg === true) {
        return { ok: true }
    }
    if (r.msg === false) {
        return { ok: false, reason: `${name} returned false`, byServer: false }
    }
    return { ok: false, reason: `${name} returned a value other than true or false`, byServer: true }
}


export default askCheck
