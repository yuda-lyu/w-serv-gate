import { isLate } from './_keepReply.mjs'


/**
 * 判斷請求是否已結束: 失敗或回覆已交給hapi送出(如options.timeout.server到期), 或連線已中斷; 其後使用端函數之結果hapi不再理會
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {Object} state 輸入_genStateOf之請求狀態物件
 * @returns {Boolean} 回傳判斷布林值
 */
function isOver(req, state) {
    return state.released !== null || req.info.completed > 0 || isLate(req) //isLate: 使用端先註冊之非同步onPreResponse進行中, 尚未到關卡之出口
}


export default isOver
