import isfun from 'wsemi/src/isfun.mjs'
import toHapiError from './_toHapiError.mjs'


/**
 * 將使用端驗證輸入之函數(options.validate之headers、params、query、payload、state)外包一層, 拋出hapi不能處理之例外時改為可處理者
 *
 * @param {*} fun 輸入函數; 非函數者(如驗證規則物件)原樣回傳
 * @returns {*} 回傳外包後之函數或原值
 */
function guardInputFun(fun) {
    if (!isfun(fun)) {
        return fun
    }
    return async function (...args) {
        try {
            return await fun.apply(this, args)
        }
        catch (err) {
            throw toHapiError(err, true)
        }
    }
}


export default guardInputFun
