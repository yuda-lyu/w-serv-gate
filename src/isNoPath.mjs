import isestr from 'wsemi/src/isestr.mjs'


/**
 * 判斷hapi請求之目標是否不含路徑
 *
 * 不含路徑者為: 自訂協定之網址只有主機名稱(如x://主機, 含其後直接接查詢字串者), 以及沒有主機名稱之網址(如x:abc, 其後之文字不是路徑). http、https等網址只有主機名稱者, 其路徑為/, 不在此列
 *
 * 此種請求不屬任何路由, hapi比對路由時可能不回覆; 宿主須於onRequest自行回覆400. 由本套件之關卡掛載之伺服器(自建與外部模式)與genExtMiss皆已處置, 不必另行呼叫
 *
 * 網址無法解析者(含OPTIONS *)為false: 由hapi自己回400
 *
 * Unit Test: {@link https://github.com/yuda-lyu/w-serv-gate/blob/master/test/api-extMiss.test.mjs Github}
 * @param {Object} req 輸入hapi之request物件, 須於onRequest擴充函數內取得者
 * @returns {Boolean} 回傳判斷布林值
 * @example
 *
 * import Hapi from '@hapi/hapi'
 * import isNoPath from 'w-serv-gate/src/isNoPath.mjs'
 *
 * let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
 * server.ext('onRequest', (req, h) => {
 *     return isNoPath(req) ? h.response({ err: 'bad request' }).code(400).takeover() : h.continue
 * })
 *
 */
function isNoPath(req) {
    let { path } = req
    return !isestr(path) || (!path.includes('/') && req.url !== null) //後者為沒有主機名稱之網址, 其後之文字不是路徑
}


export default isNoPath
