import textVhost from './_textVhost.mjs'


/**
 * 取得路由之名稱, 供訊息、紀錄與比對用
 *
 * 只由路由定義(方法、路由樣板、vhost)組成, 不含請求之實際網址
 *
 * @param {Object} route 輸入路由物件: 使用端之定義{ method, path, vhost }, 或hapi之路由物件(server.table()所得者之vhost只在settings內)
 * @returns {String} 回傳名稱字串, 如'GET /items/{id}'; 有vhost者於其後加' vhost a.b'
 */
function nameRoute({ method, path, vhost, settings }) {
    let host = textVhost(settings === undefined ? vhost : settings.vhost)
    return `${String(method).toUpperCase()} ${path}${host === '' ? '' : ` vhost ${host}`}`
}


export default nameRoute
