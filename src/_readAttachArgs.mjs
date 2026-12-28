import getOptReader from 'wsemi/src/getOptReader.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import hasUnknownKey from './_hasUnknownKey.mjs'


//KEYS, 可用之鍵; external拼錯而被忽略時, 會改以自建模式接管整個伺服器
let KEYS = ['external', 'selfGuarded']


//isServer, 是否為hapi伺服器: 以關卡所需之公開成員判定(可能為他版本或外掛內之server物件)
let isServer = (v) => {
    try {
        return ['route', 'ext', 'table'].every((k) => isfun(v[k])) && ['on', 'removeListener'].every((k) => isfun(v.events[k])) && Number.isFinite(v.info.started) && isPlainObj(v.settings.routes)
    }
    catch (err) {
        return false
    }
}


//toItem, 讀取selfGuarded之一項; 不合者為null
let toItem = (v) => {
    if (!isPlainObj(v)) {
        return null
    }
    let { method, path, vhost, ...others } = v
    let isVhost = vhost === undefined || isestr(vhost) || (Array.isArray(vhost) && vhost.length > 0 && vhost.every(isestr))
    let isValid = isestr(method) && isestr(path) && isVhost && Object.keys(others).length === 0
    return isValid ? { method, path, vhost } : null
}


/**
 * 讀取並檢查gate.attach之引數; 不合時拋錯
 *
 * @param {Object} server 輸入hapi伺服器物件
 * @param {Object} [opt] 輸入設定物件{ external, selfGuarded }
 * @returns {Object} 回傳物件{ external, selfGuarded }: selfGuarded為各項{ method, path, vhost }之副本陣列, 未給為空陣列
 */
function readAttachArgs(server, opt) {
    let fail = (msg) => {
        throw new Error(`invalid ${msg}`)
    }
    if (!isServer(server)) {
        fail('server: must be a hapi server')
    }

    let rd = getOptReader('w-serv-gate', opt)
    let external = rd.strict('external', false, isbol, 'a boolean')
    if (isPlainObj(opt) && hasUnknownKey(opt, KEYS)) {
        fail(`opt: must only have keys ${KEYS.join(', ')}`)
    }
    let selfGuarded = []
    rd.strict('selfGuarded', null, (v) => {
        selfGuarded = Array.isArray(v) ? Array.from(v, toItem) : [null]
        return !selfGuarded.includes(null)
    }, 'an array of { method, path, vhost }')
    if (external && selfGuarded.length > 0) {
        fail('opt.selfGuarded: must not be used together with opt.external')
    }

    //routes.ext, 伺服器之路由預設會被關卡於各路由之同名擴充點取代而不執行, 故要求改用server.ext
    let { onPreAuth, onPreResponse, onPostResponse } = server.settings.routes.ext || {}
    if (onPreAuth || onPreResponse || onPostResponse) {
        fail('server: must not have routes.ext.onPreAuth, routes.ext.onPreResponse or routes.ext.onPostResponse, use server.ext')
    }
    return { external, selfGuarded }
}


export default readAttachArgs
