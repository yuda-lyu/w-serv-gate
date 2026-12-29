import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import guardRouteFun from './_guardRouteFun.mjs'
import guardInputFun from './_guardInputFun.mjs'
import toHapiError from './_toHapiError.mjs'


//isItem, 是否為hapi所收之項目物件; hapi不分是否為純物件(類別之實例等照收), 只外包純物件者會漏掉其函數
let isItem = (v) => {
    return typeof v === 'object' && v !== null && !Array.isArray(v)
}


//wrapPre, 外包一個pre項目(函數或{ method, assign, failAction }); 型別不合者原樣交給hapi拒絕
let wrapPre = (item, { throwError, stopError }) => {
    if (Array.isArray(item)) {
        return item.map((v) => wrapPre(v, { throwError, stopError }))
    }
    if (isItem(item)) {
        let { method, assign, failAction, ...others } = item //逐鍵取出: hapi亦讀取原型上之鍵
        return { ...others, method: guardRouteFun(method, throwError), assign, failAction: guardRouteFun(failAction, stopError, { noContinue: true }) }
    }
    return guardRouteFun(item, throwError)
}


//wrapExt, 外包ext內之全部函數({ 擴充點: { method, options }或其陣列 }, method可為函數陣列); 型別不合者原樣交給hapi拒絕, undefined同hapi視為未給
let wrapExt = (ext, throwError) => {
    let wrapEvent = (ev) => {
        if (!isItem(ev)) {
            return ev
        }
        let { method, options, ...others } = ev //同wrapPre
        return { ...others, method: [].concat(method).map((v) => guardRouteFun(v, throwError)), options }
    }
    return Object.fromEntries(Object.entries(ext).filter(([, v]) => v !== undefined).map(([k, v]) => [k, [].concat(v).map(wrapEvent)]))
}


//wrapInputs, 外包validate內之驗證函數; 其餘各鍵(驗證規則物件、options等)原樣保留
let wrapInputs = (validate) => {
    return Object.fromEntries(Object.entries(validate).map(([k, v]) => [k, guardInputFun(v)]))
}


//throwResponse, 回覆不符response.schema時之預設處置; hapi之'error'會使系統類錯誤(如TypeError)成為未處理之rejection, 改由函數拋出則不會
let throwResponse = (req, h, err) => {
    throw toHapiError(err)
}


//buildCors, 由opt.allowedOrigins決定路由之cors, base為伺服器層之cors; 自訂之權杖標頭加入允許標頭, 否則瀏覽器之預檢不通過
let buildCors = (cors, base, { origins, external }, tokenHeader) => {
    if (origins === null && external) {
        return base ? cors : false //不更動使用端伺服器之CORS; 伺服器沒有CORS者, 路由之cors(如只給maxAge)會使hapi以預設值對全部來源開放
    }
    let origin = origins === '*' ? ['*'] : (origins || []).filter((v) => v !== 'self')
    if (origin.length === 0) {
        return false
    }
    let { additionalHeaders = isPlainObj(base) ? base.additionalHeaders : [] } = cors || {} //hapi以路由之陣列取代伺服器層者, 故須合併
    let adds = tokenHeader === 'authorization' ? [] : [tokenHeader] //authorization已在hapi之預設內
    return { ...cors, origin, additionalHeaders: [...additionalHeaders, ...adds] }
}


/**
 * 將一條已檢查之路由定義組成hapi之路由定義
 *
 * @param {Object} def 輸入_readRouteDefs所得之定義快照
 * @param {Object} ctx 輸入關卡之內部物件
 * @param {Object} ctx.cfg 輸入選項讀取結果物件
 * @param {Object} ctx.policy 輸入來源規則物件
 * @param {Object} ctx.server 輸入hapi伺服器物件
 * @param {Function} ctx.needPass 輸入確認已放行之函數, 置於pre之首
 * @param {Function} ctx.throwError 輸入使用端函數失敗之處置函數(req, h, err), 拋出例外
 * @param {Function} ctx.stopError 輸入pre之failAction失敗之處置函數(req, h, err), 回傳回覆
 * @param {Object} ctx.exts 輸入關卡掛於路由層之擴充點函數物件{ onPreAuth, onPreResponse, onPostResponse }
 * @returns {Array} 回傳hapi之路由定義陣列, 每個方法一條(GET不可有payload設定, 故不同方法不能共用一條)
 */
function buildRoute(def, { cfg, policy, server, needPass, throwError, stopError, exts }) {
    let { method, path, vhost, handler, options } = def
    let { ext = {}, pre = [], payload, validate = {}, response = {}, cors, state = {}, ...others } = options
    let base = server.settings.routes

    //userExt, 使用端之擴充點: 伺服器層預設者亦須外包, 故併入路由之設定; 與hapi相同, 路由自己之同名擴充點整個取代伺服器層者
    let userExt = { ...wrapExt(base.ext || {}, throwError), ...wrapExt(ext, throwError) }

    //faState, cookie解析早於驗證, 伺服器預設為函數者不可執行, 改為'error'
    let { failAction: faState = isfun(base.state.failAction) ? 'error' : base.state.failAction } = state

    //faValidate, 伺服器預設為函數者照用, 其餘(如'ignore')一律'error', 否則不合之輸入照樣進到處理函數
    let { failAction: faValidate = isfun(base.validate.failAction) ? base.validate.failAction : 'error' } = validate

    let { failAction: faResponse = base.response.failAction } = response

    return [].concat(method).map((m) => ({
        method: m,
        path,
        vhost,
        handler: guardRouteFun(handler, throwError),
        options: {
            ...others,
            cors: buildCors(cors, base.cors, policy, cfg.tokenHeader),
            pre: [{ method: needPass }, ...pre.map((v) => wrapPre(v, { throwError, stopError }))],
            state: { ...state, failAction: faState },
            validate: { ...wrapInputs(validate), failAction: guardRouteFun(faValidate, throwError) },
            response: { ...response, failAction: faResponse === 'error' ? throwResponse : guardRouteFun(faResponse, throwError) },
            payload: m.toUpperCase() === 'GET' ? payload : { ...payload, failAction: 'error' }, //GET而給了payload者由hapi拒絕
            ext: {
                ...userExt,
                onPreAuth: { method: exts.onPreAuth },
                onPreResponse: { method: exts.onPreResponse },
                onPostResponse: { method: exts.onPostResponse },
            },
        },
    }))
}


export default buildRoute
