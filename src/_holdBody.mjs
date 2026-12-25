//hold, 使接收src之串流恆有error之監聽, 含再接到其後之串流者(解壓)
let hold = (src) => {
    let { pipe } = src
    src.pipe = (dest, opt) => {
        dest.on('error', () => {})
        hold(dest)
        return pipe.call(src, dest, opt)
    }
}


/**
 * 使hapi接收本體之各串流恆有error之監聽, hapi自己之監聽照常作用; 規則見規則帳本R18
 *
 * 須於hapi讀本體之前呼叫. 只限由hapi讀完本體之路由: 串流路由與GET、HEAD之接收者為使用端自己之串流, 其error須由使用端得知
 *
 * @param {Object} req 輸入hapi之request物件
 */
function holdBody(req) {
    if (!['get', 'head'].includes(req.method) && req.route.settings.payload.output !== 'stream') { //GET路由之payload為null
        hold(req.raw.req)
    }
}


export default holdBody
