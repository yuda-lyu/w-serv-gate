import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import pm2resolve from 'wsemi/src/pm2resolve.mjs'


/**
 * 將失敗回覆之本體序列化為JSON文字; 不是純物件或無法序列化者拋錯
 *
 * @param {*} v 輸入本體
 * @returns {String} 回傳JSON文字
 */
function toJsonText(v) {
    if (!isPlainObj(v)) {
        pm2resolve(async () => v)() //回傳Promise者不採用, 其reject不可成為未處理之rejection; 經async函數交回者, 改了型別標籤之Promise亦收得到
        throw new Error('must be a plain object')
    }
    let text = JSON.stringify(v)
    if (text === undefined) {
        throw new Error('must be serializable to JSON')
    }
    return text
}


export default toJsonText
