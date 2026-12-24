//isUsable, hapi能否處理此例外: hapi會直接改寫例外物件(加上isBoom、output等); 已是Boom者則直接使用其output
let isUsable = (err, isInput) => {
    if (!(err instanceof Error) || !Object.isExtensible(err)) {
        return false
    }

    //於衍生物件上試寫, 有唯讀屬性者即拋錯, 而不更動原物件
    let probe = Object.create(err)
    probe.data = null
    if (err.isBoom) {
        let { headers, payload } = err.output
        return headers instanceof Object && Object.isExtensible(payload) && (!isInput || hasPaths(err))
    }
    Object.assign(probe, { isBoom: true, isServer: true, message: '', output: {} })
    return !isInput || hasPaths(err)
}


//hasPaths, 驗證輸入時, hapi逐項讀取例外之details內之path; 不合者於此拋錯
let hasPaths = ({ details }) => {
    for (let { path } of details || []) {
        path.join('.')
    }
    return true
}


//textOf, 例外之文字, 讀不到者為空字串
let textOf = (err) => {
    try {
        let text = typeof err === 'string' ? err : err.message
        return typeof text === 'string' ? text : ''
    }
    catch (e) {
        return ''
    }
}


/**
 * 將使用端函數所拋之例外轉為hapi可處理者
 *
 * hapi遇不能改寫之例外(如已凍結者)時自己會拋錯, 成為未處理之rejection而使行程結束, 該請求則懸置
 *
 * @param {*} err 輸入使用端函數所拋之值
 * @param {Boolean} [isInput=false] 輸入是否為驗證輸入之函數所拋布林值
 * @returns {Error} 回傳原例外物件; hapi不能處理者回傳新建之例外, 其data為原值
 */
function toHapiError(err, isInput = false) {
    try {
        if (isUsable(err, isInput)) {
            return err
        }
    }
    catch (e) {
        //讀取或試寫即拋錯者, 同不能處理
    }
    return Object.assign(new Error(textOf(err)), { data: err })
}


export default toHapiError
