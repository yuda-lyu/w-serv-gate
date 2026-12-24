import normHost from './_normHost.mjs'


//REG_HOST, 主機名稱、IPv4, 或以中括號包住之IPv6, 其後可帶埠
let REG_HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i


/**
 * 由Host標頭取得主機名稱(小寫, 不含埠; IPv6另正規化)
 *
 * @param {*} v 輸入主機文字, 如'127.0.0.1:8080'、'[::1]'
 * @returns {String|null} 回傳主機名稱字串, 格式不合時回傳null
 */
function parseHost(v) {
    let m = typeof v === 'string' ? REG_HOST.exec(v) : null
    if (m === null) {
        return null
    }
    let name = m[1].toLowerCase()
    return name.startsWith('[') ? normHost(name) : name
}


export default parseHost
