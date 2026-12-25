/**
 * 產生取得每個請求狀態之函數
 *
 * 狀態放WeakMap而不寫req.app, 以免與使用端之鍵衝突或被改寫
 *
 * 狀態物件: passed為放行本請求之路由宣告物件(null為尚未放行), entered為已到關卡之onRequest,
 * handed為needPass已執行(路由之pre與處理函數其後才執行), kind為失敗種類(空字串為沒有失敗), released為出口交給hapi送出之回覆(null為尚未到出口),
 * timer為本體時限之計時器(null為未曾設定), isDraining為hapi已開始收下並丟棄本體, isExpired為本體時限到期而已記錄並中斷(不含由出口記錄之408),
 * broken為回覆串流於送出中所出之錯誤(null為沒有), closedWith為連線或串流關閉當下hapi之回覆(undefined為尚未關閉)
 *
 * @returns {Function} 回傳函數(req) => 狀態物件
 */
function genStateOf() {
    let states = new WeakMap()
    return (req) => {
        if (!states.has(req)) {
            states.set(req, { passed: null, entered: false, handed: false, kind: '', released: null, timer: null, isDraining: false, isExpired: false, broken: null, closedWith: undefined })
        }
        return states.get(req)
    }
}


export default genStateOf
