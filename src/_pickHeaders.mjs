//KEEP, 失敗回覆只可帶這些標頭(其餘可能帶出內部資訊); 小寫
let KEEP = ['retry-after', 'allow']


//REG_VALUE, 標頭值須為可見ASCII與空白, 至多128字元
let REG_VALUE = /^[\x20-\x7e]{1,128}$/


/**
 * 取出失敗回覆可帶之標頭
 *
 * @param {Object} headers 輸入標頭物件, 讀取即拋錯者由呼叫端處置
 * @returns {Object} 回傳物件, 鍵為小寫之標頭名稱, 值為字串; 名稱不在清單或值不合者略過
 */
function pickHeaders(headers) {
    let kept = Object.keys(headers)
        .filter((k) => KEEP.includes(k.toLowerCase())) //標頭名稱不分大小寫, 如Boom.methodNotAllowed所給者為Allow
        .map((k) => [k.toLowerCase(), String(headers[k])])
        .filter(([, v]) => REG_VALUE.test(v))
    return Object.fromEntries(kept)
}


export default pickHeaders
