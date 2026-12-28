/**
 * 判斷是否為失敗種類之名稱: 1至64個英文字母、數字或底線, 首字為字母
 *
 * @param {*} v 輸入任意值
 * @returns {Boolean} 回傳判斷布林值
 */
function isKind(v) {
    return typeof v === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(v)
}


export default isKind
