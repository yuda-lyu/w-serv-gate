/**
 * 判斷是否為完整之來源文字(協定、主機、非預設之埠), 與瀏覽器送出之寫法逐字相同者才算
 *
 * 帶路徑、大寫主機、預設埠、'null'與含*之樣式皆不算
 *
 * @param {*} v 輸入來源文字, 如'https://a.b:8080'
 * @returns {Boolean} 回傳判斷布林值
 */
function isOrigin(v) {
    if (typeof v !== 'string' || v.includes('*')) {
        return false
    }
    try {
        return new URL(v).origin === v
    }
    catch (err) {
        return false
    }
}


export default isOrigin
