/**
 * 將主機文字正規化為用戶端會送出之主機名稱(小寫, 不含埠; IPv6為最短寫法)
 *
 * @param {String} v 輸入主機文字, 可帶埠, 如'A.b:8080'、'[0:0::1]'
 * @returns {String|null} 回傳主機名稱字串, 無法解析時回傳null
 */
function normHost(v) {
    try {
        return new URL(`http://${v}`).hostname
    }
    catch (err) {
        return null
    }
}


export default normHost
