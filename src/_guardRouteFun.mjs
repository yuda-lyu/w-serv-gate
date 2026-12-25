import isfun from 'wsemi/src/isfun.mjs'
import holdStream from './_holdStream.mjs'
import toHapiError from './_toHapiError.mjs'


/**
 * 將使用端之路由函數(處理函數、pre、ext、failAction)外包一層, 使其任何結果皆能得到回覆
 *
 * 拋錯、回傳Error、回傳h.continue以外之Symbol、回傳無法讀取pipe之物件皆為失敗: hapi收到h.abandon不會回覆而使請求懸置, 本套件不提供自行接手連線之用法
 *
 * @param {*} fun 輸入函數; 非函數者(如物件形式之處理函數、'error'等字串)原樣回傳
 * @param {Function} onFail 輸入失敗時之處置函數(req, h, err), err已轉為hapi能處理者, 其回傳值或所拋之例外即為外包後函數之結果
 * @returns {*} 回傳外包後之函數或原值
 */
function guardRouteFun(fun, onFail) {
    if (!isfun(fun)) {
        return fun
    }
    return async function (...args) {
        let [req, h] = args
        try {
            let r = await fun.apply(this, args)
            if (r instanceof Error) {
                throw r
            }
            if (typeof r === 'symbol' && r !== h.continue) {
                throw new Error('a route function must not return a symbol other than h.continue')
            }
            isfun(r?.pipe) //hapi亦讀取此鍵, 讀取即拋錯者視為失敗; 其他鍵不在此讀
            holdStream(r)
            return r
        }
        catch (err) {
            return onFail(req, h, toHapiError(err))
        }
    }
}


export default guardRouteFun
