/**
 * 本體時限之正式值(毫秒): 到期而請求之本體仍未收完, 即中斷連線
 *
 * grace: 路由有payload.timeout時, 另加之寬限
 * special: 未知路徑與CORS預檢
 * discard: 路由之payload.timeout為false而本體已確定不收(過大、型別不接受、格式錯誤), 收下丟棄之時間
 *
 * 此為固定規格, 不提供選項; 測試以_genGate之第二引數縮短
 */
let bodyLimits = Object.freeze({
    grace: 1000,
    special: 10000,
    discard: 60000,
})


export default bodyLimits
