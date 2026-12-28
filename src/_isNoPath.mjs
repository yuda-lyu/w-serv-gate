import isestr from 'wsemi/src/isestr.mjs'


/**
 * 判斷請求之目標是否不含路徑(如x://主機; http、https等網址只有主機名稱者, 其路徑為/, 不在此列)
 *
 * 此種請求不屬任何路由, 由關卡回400; 網址無法解析者(req.url為null, 含OPTIONS *)由hapi回400, 不在此判斷
 *
 * @param {Object} req 輸入hapi之request物件
 * @returns {Boolean} 回傳判斷布林值
 */
function isNoPath(req) {
    let { path } = req
    return !isestr(path) || (!path.includes('/') && req.url !== null) //後者為沒有主機名稱之網址, 其後之文字不是路徑
}


export default isNoPath
