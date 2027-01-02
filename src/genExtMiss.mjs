import getOptReader from 'wsemi/src/getOptReader.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import hasUnknownKey from './_hasUnknownKey.mjs'
import isSpecial from './_isSpecial.mjs'
import isNoPath from './isNoPath.mjs'


//KEYS, 可用之鍵
let KEYS = ['onlyBody']


//isServer, 是否為hapi伺服器: 以本函數所需之公開成員判定
let isServer = (v) => {
    try {
        return isfun(v.match) && isfun(v.ext)
    }
    catch (err) {
        return false
    }
}


//hasBody, 請求是否宣告帶有本體; hapi亦依此兩個標頭決定是否先收下本體才回覆
let hasBody = ({ headers }) => {
    return 'transfer-encoding' in headers || /[1-9]/.test(headers['content-length'])
}


//isUnreadable, hapi是否無法解析該網址(此時path為其原文): 放行即由hapi立即回覆, 不收本體
//可解析者之路徑以/起首且不含?與#, 先以此判定: 讀取req.url會使hapi另行解析一次
let isUnreadable = (req) => {
    return !/^\/[^?#]*$/.test(req.path) && req.url === null
}


/**
 * 產生hapi之onRequest擴充函數: 未命中任何路由之請求, 於收取本體之前即回覆
 *
 * hapi對未命中者先收下並丟棄整個本體才回404, 而此類請求不經任何路由之驗證與大小限制. 掛上本函數後, 回覆之狀態碼、本體與標頭(含CORS)同hapi自己對該請求之回覆, 而本體未收完者於回覆後關閉連線:
 * 未命中者404; 路徑含無法解碼之跳脫碼者, 與請求目標不含路徑者(見isNoPath)400
 *
 * CORS預檢(OPTIONS)不帶本體, 照常由hapi回覆; OPTIONS帶本體而沒有自己之路由者視為未命中. 有自己之OPTIONS路由者屬命中, 照常執行
 *
 * 何時掛上由宿主決定: 擴充依註冊次序執行, 先於本函數註冊之onRequest(如改寫網址者)先執行, 其後者只在放行時執行. 掛上之後才註冊之路由照常可命中
 *
 * 回覆為一般回覆而不是例外, 故宿主於onPreResponse改寫hapi之404例外者看不到; 須保留該改寫者給opt.onlyBody為true, 不帶本體者即照舊由hapi回覆
 *
 * createServGate不會自動掛上本函數: 其自建模式對未命中者另有來源檢查與回覆形狀, 外部模式不管別人之路由
 *
 * Unit Test: {@link https://github.com/yuda-lyu/w-serv-gate/blob/master/test/api-extMiss.test.mjs Github}
 * @param {Object} server 輸入hapi伺服器物件, 無效時拋錯
 * @param {Object} [opt={}] 輸入設定物件, 預設{}, 有表列以外之鍵時拋錯
 * @param {Boolean} [opt.onlyBody=false] 輸入是否只處置帶本體之請求布林值, 為true時不帶本體者一律放行(含請求目標不含路徑者), 無效時拋錯, 預設false
 * @returns {Function} 回傳hapi之onRequest擴充函數(req, h) => hapi之回覆或h.continue
 * @example
 *
 * import Hapi from '@hapi/hapi'
 * import genExtMiss from 'w-serv-gate/src/genExtMiss.mjs'
 *
 * let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
 * server.route({ method: 'POST', path: '/upload', handler: () => 'ok' })
 *
 * server.ext('onRequest', genExtMiss(server))
 *
 * await server.start()
 * //POST /none 帶大本體: 不收本體即回 404 並關閉連線
 *
 */
function genExtMiss(server, opt) {
    let fail = (msg) => {
        throw new Error(`genExtMiss: invalid ${msg}`)
    }

    //check
    if (!isServer(server)) {
        fail('server: must be a hapi server')
    }
    if (isPlainObj(opt) && hasUnknownKey(opt, KEYS)) {
        fail(`opt: must only have keys ${KEYS.join(', ')}`)
    }
    let onlyBody = false
    try {
        onlyBody = getOptReader('w-serv-gate', opt).strict('onlyBody', false, isbol, 'a boolean')
    }
    catch (err) {
        throw new Error(`genExtMiss: ${err.message}`)
    }

    //refuse, 形狀同hapi自己之失敗回覆
    let refuse = (h, code, error) => {
        return h.response({ statusCode: code, error, message: error }).code(code).takeover()
    }

    return (req, h) => {
        if (onlyBody && !hasBody(req)) {
            return h.continue
        }
        if (isNoPath(req)) {
            return refuse(h, 400, 'Bad Request')
        }
        if (isUnreadable(req)) {
            return h.continue
        }

        //route, 沒有主機名稱之網址(如x:a/b)其路徑不以/起首, hapi自第一個/起比對; 路徑含無法解碼之跳脫碼者拋錯
        let route = null
        try {
            route = server.match(req.method, req.path.slice(req.path.indexOf('/')), req.info.hostname)
        }
        catch (err) {
            return refuse(h, 400, 'Bad Request')
        }

        //hapi內建之預檢路由對全部OPTIONS皆命中: 預檢不帶本體, 帶本體者視為未命中
        if (route === null || (isSpecial({ route }) && hasBody(req))) {
            return refuse(h, 404, 'Not Found')
        }
        return h.continue
    }
}


export default genExtMiss
