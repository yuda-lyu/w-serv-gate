/**
 * 計算請求中某標頭實際出現之次數
 *
 * Node合併標頭時, 重複之host與authorization只留第一個, 故須由原始標頭計數
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {String} name 輸入標頭名稱字串, 小寫
 * @returns {Number} 回傳次數; 沒有原始標頭者(server.inject)為0
 */
function countHeader(req, name) {
    let raw = req.raw.req.rawHeaders || []
    return raw.filter((v, i) => i % 2 === 0 && v.toLowerCase() === name).length
}


export default countHeader
