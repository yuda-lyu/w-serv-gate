import isSpecial from './_isSpecial.mjs'


/**
 * 判斷請求是否為路徑無法解碼(如含單獨之百分號)之CORS預檢
 *
 * 其他方法之此種路徑, hapi以400拒絕; 預檢則由hapi自己之處理函數另行比對路由而拋出內部錯誤, 故須自行判斷
 *
 * @param {Object} req 輸入hapi之request物件
 * @returns {Boolean} 回傳判斷布林值
 */
function isBadPreflight(req) {
    if (req.method !== 'options' || !isSpecial(req)) {
        return false
    }
    try {
        decodeURIComponent(req.path)
        return false
    }
    catch (err) {
        return true
    }
}


export default isBadPreflight
