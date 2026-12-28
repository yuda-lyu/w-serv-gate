import { isGuarded } from './_guardRouteFun.mjs'


//POINTS, 關卡自己不使用之路由層擴充點; 其餘三點由關卡之設定取代
let POINTS = ['onCredentials', 'onPostAuth', 'onPreHandler', 'onPostHandler']


/**
 * 判斷已註冊之路由上是否有未經關卡外包之擴充點函數
 *
 * 伺服器層預設與路由自己之ext於註冊前即已外包; server.rules與物件形式處理函數之defaults所給者, hapi於註冊時才併入, 註冊之後不能再外包
 *
 * @param {Object} settings 輸入hapi所組成之路由設定物件
 * @returns {Boolean} 回傳判斷布林值
 */
function hasOuterExt(settings) {
    let ext = settings.ext || {}
    return POINTS.some((k) => [].concat(ext[k] || []).some(({ method }) => ![].concat(method).every(isGuarded)))
}


export default hasOuterExt
