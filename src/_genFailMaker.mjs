import getOptReader from 'wsemi/src/getOptReader.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'


/**
 * 產生gate.genFail
 *
 * @param {WeakMap} fails 輸入對照表, 記錯誤物件至其對外內容; 出口以物件身分辨認, 外觀相同之物件不算
 * @returns {Function} 回傳函數(kind, status, msg, { data, cause }) => Error
 */
function genFailMaker(fails) {
    return (kind, status, msg, opt) => {
        let fail = (text) => {
            throw new Error(`genFail: invalid ${text}`)
        }
        if (typeof kind !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/i.test(kind)) {
            fail('kind: must be a name of 1 to 64 letters, digits or underscores')
        }
        if (!Number.isInteger(status) || status < 400 || status > 599) {
            fail('status: must be an integer from 400 to 599')
        }
        if (!isestr(msg)) {
            fail('msg: must be a non-empty string')
        }
        let rd = getOptReader('w-serv-gate', opt)
        let err = new Error(msg)
        fails.set(err, { kind, status, msg, data: rd('data', {}, isPlainObj), cause: rd.read('cause') })
        return err
    }
}


export default genFailMaker
