import hold from './_holdStream.mjs'


/**
 * 使處理函數所回傳之串流出錯時, 服務照常且該請求得以結束
 *
 * 供沒有掛關卡之hapi伺服器使用: 須於取得處理函數之結果時即呼叫, 之後照常把該結果交給hapi. 由gate.route註冊之路由已由關卡處置(出錯於送出之前者回500), 不必呼叫
 *
 * 呼叫之後:
 * 串流恆有error之監聽, 出錯時不會成為沒有人處理之error事件而使行程結束; 出錯而沒有其他監聽者時, 另銷毀該串流
 * 於hapi取用之前即已出錯或關閉者, 於取用後再發出一次該事件, 使hapi結束該請求: 出錯者中斷連線, 沒有例外而關閉者結束回覆. 使用端自己掛於該串流之監聽因此會再收到一次
 * hapi不能處理之例外(如已凍結者)改為新建之例外, 其data為原值
 *
 * 只處置所給之串流本身: 以原串流.pipe(轉換串流)取得而回傳轉換串流者, 原串流之出錯須由使用端處置(如以node:stream之pipeline相接)
 *
 * Unit Test: {@link https://github.com/yuda-lyu/w-serv-gate/blob/master/test/api-holdStream.test.mjs Github}
 * @param {*} res 輸入處理函數之回傳值: 串流, 或以串流為內容之hapi回覆物件(h.response(串流)); 其他任何值不處置, 亦不拋錯
 * @returns {Boolean} 回傳res是否為串流或以串流為內容布林值
 * @example
 *
 * import fs from 'fs'
 * import Hapi from '@hapi/hapi'
 * import holdStream from 'w-serv-gate/src/holdStream.mjs'
 *
 * let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
 * server.route({
 *     method: 'GET',
 *     path: '/file',
 *     handler: () => {
 *         let r = fs.createReadStream('./data.bin') //不存在或讀到一半出錯者, 服務照常
 *         holdStream(r)
 *         return r
 *     },
 * })
 *
 * await server.start()
 *
 */
function holdStream(res) {
    return hold(res, true, true)
}


export default holdStream
