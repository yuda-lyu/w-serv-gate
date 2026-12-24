import normHost from './_normHost.mjs'
import parseHost from './_parseHost.mjs'


/**
 * 判斷請求行是否為絕對網址, 且其主機名稱與Host不同
 *
 * hapi以網址內之主機比對vhost並填入req.info與req.url, 而不看Host標頭; 兩者不同時, 對Host所做之檢查等於沒有做
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {String} [host] 輸入Host標頭
 * @returns {Boolean} 回傳判斷布林值; 請求行為路徑者, 沒有網址者, 或無法解析而由hapi回400者(含OPTIONS *)為false
 */
function isOtherTarget(req, host) {
    let { url } = req.raw.req
    if (url === null || url.startsWith('/')) { //null: server.inject之網址不含路徑者, 由isNoPath判斷
        return false
    }
    let target = null
    try {
        target = new URL(url).hostname
    }
    catch (err) {
        return false
    }
    let name = parseHost(host)
    return name === null || normHost(name) !== target
}


export default isOtherTarget
