import getOptReader from 'wsemi/src/getOptReader.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import hasUnknownKey from './_hasUnknownKey.mjs'
import isAppOrigin from './_isAppOrigin.mjs'
import isOrigin from './_isOrigin.mjs'
import normHost from './_normHost.mjs'
import parseHost from './_parseHost.mjs'


//KEYS, 可用之鍵; 其餘一律拒絕, 因安全類選項拼錯而被忽略時, 伺服器會少一道檢查而沒有人知道
let KEYS = ['token', 'verify', 'can', 'usePublic', 'nameVerify', 'nameExternal', 'nameSelfGuarded', 'tokenHeader', 'checkTimeoutMs', 'allowedHosts', 'allowedOrigins', 'toReply', 'tag', 'funLog', 'logDetail']


//isToken, 1至4096個可見ASCII字元, 無空白
let isToken = (v) => {
    return typeof v === 'string' && /^[\x21-\x7e]{1,4096}$/.test(v)
}


//isHeaderName, HTTP標頭名稱(RFC 9110之token)
let isHeaderName = (v) => {
    return typeof v === 'string' && /^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(v)
}


//toHosts, 轉為主機名稱陣列(正規化, 不含埠), 使其與用戶端所送者相同; 不是非空陣列或任一項不合者為null
let toHosts = (v) => {
    let hosts = Array.isArray(v) ? Array.from(v, (x) => parseHost(x) === null ? null : normHost(x)) : []
    return hosts.length === 0 || hosts.includes(null) ? null : hosts
}


//toOrigins, 轉為來源陣列之副本或'*'; 不合者為null
let toOrigins = (v) => {
    if (v === '*') {
        return v
    }
    let origins = Array.isArray(v) ? Array.from(v) : null
    return origins !== null && origins.every((x) => x === 'self' || isOrigin(x) || isAppOrigin(x)) ? origins : null
}


/**
 * 讀取createServGate之選項; 不合時拋錯, 訊息只含鍵名與規定, 不含輸入值
 *
 * @param {Object} opt 輸入選項物件, 各鍵見createServGate
 * @returns {Object} 回傳選項讀取結果物件: 未給之token、verify、can、allowedHosts、allowedOrigins、toReply、funLog為null, tokenHeader為小寫, allowedHosts為主機名稱陣列, logDetail為原值(由wsemi之getDiag判定)
 */
function readGateOpt(opt) {
    let fail = (msg) => {
        throw new Error(`invalid ${msg}`)
    }

    //rd, 各鍵於此一次讀完(每鍵只取一次)
    let rd = getOptReader('w-serv-gate', opt, { keys: KEYS })

    //convert, 嚴格讀取需轉換之鍵: 檢測當下即取轉換結果, 使檢測之值即使用之值
    let convert = (key, to, desc) => {
        let r = null
        rd.strict(key, null, (v) => {
            r = to(v)
            return r !== null
        }, desc)
        return r
    }

    let token = rd.strict('token', null, isToken, 'a string of 1 to 4096 visible ASCII characters without spaces')
    if (isPlainObj(opt) && hasUnknownKey(opt, KEYS)) {
        fail(`opt: must only have keys ${KEYS.join(', ')}`)
    }
    let verify = rd.strict('verify', null, isfun, 'a function')
    let can = rd.strict('can', null, isfun, 'a function')
    let usePublic = rd.strict('usePublic', false, isbol, 'a boolean')
    let tokenHeader = rd.strict('tokenHeader', 'authorization', isHeaderName, 'an HTTP header name').toLowerCase()
    let allowedHosts = convert('allowedHosts', toHosts, 'a non-empty array of host names')
    let allowedOrigins = convert('allowedOrigins', toOrigins, '\'*\' or an array of \'self\' and origins like https://a.b:8080')

    if (token !== null && verify !== null) {
        fail('opt.verify: must not be used together with opt.token')
    }
    if (usePublic && (token !== null || verify !== null)) {
        fail('opt.usePublic: must not be used together with opt.token or opt.verify')
    }
    if (!usePublic && token === null && verify === null) {
        fail('opt.token: must be given unless opt.verify is given or opt.usePublic is true')
    }
    if (allowedOrigins !== null && allowedOrigins.includes('self') && allowedHosts === null) {
        fail('opt.allowedHosts: must be given when opt.allowedOrigins has \'self\'')
    }

    return {
        token,
        verify,
        can,
        usePublic,
        tokenHeader,
        allowedHosts,
        allowedOrigins,
        nameVerify: rd('nameVerify', 'opt.token or opt.verify', isestr),
        nameExternal: rd('nameExternal', 'opt.external', isestr),
        nameSelfGuarded: rd('nameSelfGuarded', 'opt.selfGuarded', isestr),
        checkTimeoutMs: rd.int('checkTimeoutMs', 10000, { min: 1, use: 'timer' }),
        toReply: rd('toReply', null, isfun),
        tag: rd('tag', 'w-serv-gate', isestr),
        funLog: rd('funLog', null, isfun),
        logDetail: rd.read('logDetail'),
    }
}


export default readGateOpt
