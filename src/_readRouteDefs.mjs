import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import nameRoute from './_nameRoute.mjs'


//readGate, 讀取宣告: 不合者回傳null; 物件者恰有can或check一個鍵, 取副本並凍結, 使其後之改寫(含自gate.table()取得者)不影響授權
//can與check不可並用: check取代opt.verify, 而opt.can以已通過opt.verify為前提
let readGate = (gate) => {
    if (gate === 'public' || gate === 'login') {
        return gate
    }
    if (!isPlainObj(gate)) {
        return null
    }
    let copy = { ...gate }
    let keys = Object.keys(copy)
    let isValid = keys.length === 1 && ((keys[0] === 'can' && isestr(copy.can)) || (keys[0] === 'check' && isfun(copy.check)))
    return isValid ? Object.freeze(copy) : null
}


//isMethod, 非空字串或其非空陣列
let isMethod = (v) => {
    return Array.isArray(v) ? v.length > 0 && v.every(isestr) : isestr(v)
}


//isErrorOr, 未給、'error', 或通過check者
let isErrorOr = (v, check) => {
    return v === undefined || v === 'error' || check(v)
}


//RULES, 路由定義之各鍵規定: [鍵, 檢測函數(定義快照)=>是否合規, 規定文字]; 依序檢測, 取第一個不合者
let RULES = [
    ['handler', ({ handler }) => isfun(handler) || isPlainObj(handler), 'be a function or a hapi handler object'],
    ['options', ({ options }) => isPlainObj(options), 'be a plain object'],
    ...['handler', 'rules', 'json'].map((k) => [`options.${k}`, ({ options }) => options[k] === undefined, 'not be given']),
    ...['ext', 'payload', 'response', 'state', 'validate'].map((k) => [`options.${k}`, ({ options }) => options[k] === undefined || isPlainObj(options[k]), 'be a plain object']),
    ['options.pre', ({ options }) => options.pre === undefined || Array.isArray(options.pre), 'be an array'],
    ...['onPreAuth', 'onPreResponse', 'onPostResponse'].map((k) => [`options.ext.${k}`, ({ options: { ext = {} } }) => ext[k] === undefined, 'not be given']),
    ['options.payload.failAction', ({ options: { payload = {} } }) => isErrorOr(payload.failAction, () => false), 'be \'error\''],
    ['options.state.failAction', ({ options: { state = {} } }) => isErrorOr(state.failAction, (v) => v === 'log' || v === 'ignore'), 'be \'error\', \'log\' or \'ignore\''],
    ['options.validate.failAction', ({ options: { validate = {} } }) => isErrorOr(validate.failAction, isfun), 'be \'error\' or a function'],
    ['options.cors', ({ options: { cors = {} } }) => isPlainObj(cors) && cors.origin === undefined, 'be an object without origin, use opt.allowedOrigins'],
]


/**
 * 檢查並讀取一批路由定義; 任一條不合即拋錯, 訊息只含位置、規定與路由名稱
 *
 * @param {Object|Array} defs 輸入路由定義物件或其陣列
 * @param {Object} ctx 輸入檢查所需之物件
 * @param {Boolean} ctx.hasCan 輸入是否已給opt.can布林值
 * @param {Object|null} ctx.server 輸入hapi伺服器物件, null為尚未掛到伺服器, 不檢查伺服器之設定
 * @returns {Array} 回傳定義快照陣列, 各元素含{ gate, method, path, vhost, handler, options }
 */
function readRouteDefs(defs, { hasCan, server }) {
    let fail = (msg) => {
        throw new Error(`route: invalid ${msg}`)
    }
    let namesOf = (rows) => rows.map((r) => nameRoute(r)).join(', ')

    let rows = [].concat(defs).map((def, i) => {
        if (!isPlainObj(def)) {
            fail(`defs[${i}]: must be a plain object`)
        }
        //各鍵只讀一次, 其後只用此快照
        let { gate, method, path, vhost, handler, options = {}, ...others } = def
        if (!isMethod(method) || !isestr(path)) {
            fail(`defs[${i}]: must have method and path`)
        }
        return { at: `defs[${i}]`, others: Object.keys(others), gate: readGate(gate), method, path, vhost, handler, options }
    })

    //gate, 沒有宣告或寫錯者一次全部列出
    let bads = rows.filter((r) => r.gate === null)
    if (bads.length > 0) {
        fail(`${bads.map((r) => `${r.at}.gate`).join(', ')}: must be 'public', 'login', { can: a non-empty string } or { check: a function } (${namesOf(bads)})`)
    }
    let cans = rows.filter((r) => r.gate.can !== undefined)
    if (cans.length > 0 && !hasCan) {
        fail(`opt.can: must be a function when a route declares { can } (${namesOf(cans)})`)
    }

    for (let row of rows) {
        if (row.others.length > 0) {
            fail(`${row.at}.${row.others[0]}: must not be given (${nameRoute(row)})`)
        }
        let rule = RULES.find(([, check]) => !check(row))
        if (rule !== undefined) {
            fail(`${row.at}.${rule[0]}: must ${rule[2]} (${nameRoute(row)})`)
        }
    }
    if (rows.length > 0 && server !== null && server.settings.routes.json.escape === true) {
        fail(`server: must not have routes.json.escape (${namesOf(rows)})`)
    }
    return rows
}


export default readRouteDefs
