//KEEP, 例外所帶之標頭只保留這些(其餘可能帶出內部資訊); 小寫
let KEEP = ['retry-after', 'allow']


//REG_VALUE, 保留之標頭值須為可見ASCII與空白, 至多128字元
let REG_VALUE = /^[\x20-\x7e]{1,128}$/


//causeOf, 例外所包之原始錯誤, 沒有者為例外自己
let causeOf = (err) => {
    try {
        let { data } = err
        return data instanceof Error ? data : err
    }
    catch (e) {
        return err
    }
}


/**
 * 讀取例外(Boom)之狀態碼、可保留之標頭與原始錯誤
 *
 * 使用端可拋出任意形狀之物件(含假造之Boom), 讀取拋錯或狀態碼不是整數者一律視為500; 整數之範圍由failOfStatus判斷
 *
 * @param {Object} err 輸入例外物件
 * @returns {Object} 回傳物件{ status, headers, cause }: cause供紀錄用, 為err所包之原始錯誤或err自己
 */
function readBoom(err) {
    let cause = causeOf(err)
    try {
        let { output: { statusCode, headers } } = err
        let kept = Object.keys(headers)
            .filter((k) => KEEP.includes(k.toLowerCase())) //標頭名稱不分大小寫, 如Boom.methodNotAllowed所給者為Allow
            .map((k) => [k.toLowerCase(), String(headers[k])])
            .filter(([, v]) => REG_VALUE.test(v))
        return {
            status: Number.isInteger(statusCode) ? statusCode : 500,
            headers: Object.fromEntries(kept),
            cause,
        }
    }
    catch (e) {
        return { status: 500, headers: {}, cause }
    }
}


export default readBoom
