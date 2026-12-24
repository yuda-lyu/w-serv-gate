/**
 * 判斷選項物件是否有表列以外之鍵; 無法列舉者(如會拋錯之Proxy)視為有
 *
 * @param {Object} opt 輸入選項物件
 * @param {Array} keys 輸入可用鍵名之字串陣列
 * @returns {Boolean} 回傳判斷布林值
 */
function hasUnknownKey(opt, keys) {
    try {
        return Object.keys(opt).some((k) => !keys.includes(k))
    }
    catch (err) {
        return true
    }
}


export default hasUnknownKey
