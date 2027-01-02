import isfun from 'wsemi/src/isfun.mjs'
import toHapiError from './_toHapiError.mjs'


//wraps, 已改寫emit之串流; 同一串流只改寫一次
let wraps = new WeakSet()


//closeStream, 銷毀串流, 銷毀時所拋之例外不理會; 不能交給destroy之例外(讀取即拋錯), 改為不帶例外
export let closeStream = (src, err) => {
    for (let v of [err, undefined]) {
        try {
            src.destroy(v)
            return
        }
        catch (e) {
            //續試下一種
        }
    }
}


//replays, 已改寫pipe之串流; 同一串流只改寫一次
let replays = new WeakSet()


//firsts, 已出錯之串流 → 其第一個例外(放在陣列, 使例外為任何值時皆可分辨有無)
let firsts = new WeakMap()


//replay, 於hapi取用(呼叫pipe)之前即已出錯或已關閉者, 取用之後再發出一次該事件: hapi只監看取用後之事件, 否則既不回覆也不中斷
//以setImmediate延後, hapi於同一輪內才依序掛妥其後各串流(壓縮等)之監聽
let replay = (src) => {
    let { pipe } = src
    src.pipe = (...args) => {
        let ev = null
        if (firsts.has(src)) {
            ev = ['error', ...firsts.get(src)]
        }
        else if (src.closed) {
            ev = ['close']
        }
        let r = pipe.apply(src, args)
        if (ev !== null) {
            setImmediate(() => src.emit(...ev))
        }
        return r
    }
}


//look, 本套件所掛之監聽, 最先執行: 該次沒有其他監聽者時銷毀串流, 使出口得知其已出錯; 其他監聽者可能於執行時自行移除, 故須於最先判斷
let look = function (err) {
    if (!firsts.has(this)) {
        firsts.set(this, [err])
    }
    if (this.listeners('error').every((v) => v === look)) {
        closeStream(this, err)
    }
}


//hideLook, 使該串流之listenerCount不計入look: Node之pipe以監聽數為0得知沒有其他人處置, 而自行銷毀串流
let hideLook = (src) => {
    let { listenerCount } = src
    let value = (name, ...args) => {
        let n = listenerCount.call(src, name, ...args)
        return name === 'error' && args.length === 0 && src.listeners('error').includes(look) ? n - 1 : n
    }
    Object.defineProperty(src, 'listenerCount', { value, writable: true, configurable: true })
}


/**
 * 使回覆所用之串流恆有error之監聽
 *
 * 須於取得串流時即呼叫. 出錯之處置與紀錄不在此, 見_genOutlet之watchStream
 *
 * @param {*} res 輸入使用端函數之回傳值或hapi之回覆物件
 * @param {Boolean} [isReply=false] 輸入是否為交給hapi作為回覆者布林值, 是者另使交給各監聽之error皆為hapi能處理者; 使用端可能自行讀取者(pre之值等)不可為是, 其例外須維持原物件
 * @param {Boolean} [isReplay=false] 輸入是否於hapi取用後再發出一次取用前之出錯或關閉布林值, 供沒有掛關卡之伺服器使用(見holdStream.mjs); 關卡之路由由出口判定而回500, 不需要
 * @returns {Boolean} 回傳res是否為串流或以串流為內容之布林值
 */
function holdStream(res, isReply = false, isReplay = false) {
    try {
        let src = isfun(res?.pipe) ? res : res?.source
        if (!isfun(src?.pipe)) {
            return false
        }
        if (!src.listeners('error').includes(look)) {
            src.prependListener('error', look)
            hideLook(src)
        }
        if (isReply && !wraps.has(src)) {
            let { emit } = src
            src.emit = (name, ...args) => emit.call(src, name, ...(name === 'error' ? [toHapiError(args[0])] : args))
            wraps.add(src)
        }
        if (isReplay && !replays.has(src)) {
            replay(src)
            replays.add(src)
        }
        return true
    }
    catch (err) { //讀取即拋錯之物件, 由hapi或出口判斷
        return false
    }
}


export default holdStream
