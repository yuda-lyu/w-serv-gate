//NO_PAGES, 這些協定之頁面送出之Origin為'null'而不是自己之網址, 列入亦不會相符
let NO_PAGES = ['file:', 'blob:', 'data:', 'about:', 'javascript:']


/**
 * 判斷是否為桌面或行動殼層之自訂協定來源文字(如'app://main'、'capacitor://localhost'), 只供檢查opt.allowedOrigins所列者
 *
 * 網址規則對自訂協定不定義來源(new URL(v).origin為字串'null'), 故只看寫法: 小寫之協定與主機, 可帶埠; 帶路徑、帳號或*者不算
 * 請求所帶之Origin為'null'者不是來源文字, 不會與任何一項相符
 *
 * @param {*} v 輸入來源文字
 * @returns {Boolean} 回傳判斷布林值
 */
function isAppOrigin(v) {
    if (typeof v !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\/[a-z0-9._-]+(:\d{1,5})?$/.test(v)) {
        return false
    }
    try {
        let u = new URL(v)
        return u.origin === 'null' && !NO_PAGES.includes(u.protocol)
    }
    catch (err) { //埠超出範圍等
        return false
    }
}


export default isAppOrigin
