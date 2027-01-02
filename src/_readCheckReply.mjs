import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import hasUnknownKey from './_hasUnknownKey.mjs'
import pickHeaders from './_pickHeaders.mjs'
import toJsonText from './_toJsonText.mjs'


//isStatus, 可用之狀態碼: 失敗之400至599, 與200(既定回覆形狀以本體表示失敗者)
let isStatus = (v) => {
    return Number.isInteger(v) && (v === 200 || (v >= 400 && v <= 599))
}


/**
 * 讀取路由之檢查函數({ check })所回傳之{ reply }
 *
 * 各鍵只讀一次, 本體於此即序列化, 故其後之改寫不影響回覆. 可用之範圍同關卡既有之拒絕回覆: 本體為純物件(JSON), 標頭只有retry-after與allow
 *
 * @param {*} v 輸入檢查函數之結果
 * @returns {Object|null} 回傳物件{ status, text, headers }: text為本體之JSON文字; 不合規定者(含有其他鍵、讀取即拋錯、無法序列化)為null
 */
function readCheckReply(v) {
    try {
        if (!isPlainObj(v) || hasUnknownKey(v, ['reply'])) {
            return null
        }
        let { reply } = v
        if (!isPlainObj(reply) || hasUnknownKey(reply, ['status', 'body', 'headers'])) {
            return null
        }
        let { status = 401, body, headers = {} } = reply
        if (!isStatus(status) || !isPlainObj(headers)) {
            return null
        }
        let kept = pickHeaders(headers)
        if (Object.keys(kept).length !== Object.keys(headers).length) {
            return null
        }
        return { status, text: toJsonText(body), headers: kept }
    }
    catch (err) {
        return null
    }
}


export default readCheckReply
