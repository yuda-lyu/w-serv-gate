import pickHeaders from './_pickHeaders.mjs'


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
        return {
            status: Number.isInteger(statusCode) ? statusCode : 500,
            headers: pickHeaders(headers),
            cause,
        }
    }
    catch (e) {
        return { status: 500, headers: {}, cause }
    }
}


export default readBoom
