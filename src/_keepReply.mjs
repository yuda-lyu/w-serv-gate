import { AsyncLocalStorage } from 'async_hooks'
import isfun from 'wsemi/src/isfun.mjs'
import holdStream, { closeStream } from './_holdStream.mjs'


//steps, 目前之程式屬於哪一個請求之處理步驟(讀本體、驗證、處理函數等), 其值為該請求之標記; 交出回覆之過程(onPreResponse、送出)為null
let steps = new AsyncLocalStorage()


//marks, 請求 → 其標記(空物件); steps之值不可為請求本身, 使請求於結束後可被回收
let marks = new WeakMap()


//isLate, 目前之程式是否為該請求之處理步驟, 而回覆已先行交出
export let isLate = (req) => {
    return req._isReplied === true && marks.has(req) && steps.getStore() === marks.get(req)
}


//ends, 處理步驟進行中之請求 → 其結束後要執行之函數
let ends = new WeakMap()


//afterSteps, 於請求之處理步驟結束後執行fun; 沒有進行中者立即執行
export let afterSteps = (req, fun) => {
    if (ends.has(req)) {
        ends.get(req).push(fun)
    }
    else {
        fun()
    }
}


//earlys, 比對路由之前即已交出回覆之請求
let earlys = new WeakSet()


//isEarly, 回覆是否於比對路由之前即已交出: 由特殊路由之流程送出, 其後雖比對到路由, 該路由之路由層擴充點不執行
export let isEarly = (req) => {
    return earlys.has(req)
}


/**
 * 使已交出之回覆不被處理步驟其後所得之結果取代, 並使hapi所得之回覆為串流者皆經holdStream
 *
 * 須於onRequest呼叫, 早於處理步驟. 使用hapi之請求物件之非公開成員_lifecycle、_reply、_setResponse與_isReplied, 沒有前三者時不作用; 規則與hapi升版時之複查見規則帳本R17
 *
 * @param {Object} req 輸入hapi之request物件
 * @param {Function} isOurs 輸入判斷請求是否由關卡負責之函數(req) => Boolean, 不是者維持hapi原本之行為; 比對路由之前後各會呼叫
 */
function keepReply(req, isOurs) {
    let { _lifecycle: run, _reply: reply, _setResponse: set } = req
    if (![run, reply, set].every(isfun)) {
        return
    }

    let mark = marks.get(req) || {} //同一請求可經兩個關卡
    marks.set(req, mark)
    if (req._isReplied === true) { //使用端先註冊之非同步onRequest進行中, 回覆已開始交出
        earlys.add(req)
    }

    let isRunning = false //處理步驟是否進行中
    req._lifecycle = async () => {
        if (!isOurs(req)) {
            return run.call(req)
        }
        isRunning = true
        let isOuter = !ends.has(req) //同一請求經兩個關卡者, 由外層執行
        if (isOuter) {
            ends.set(req, [])
        }
        try {
            await steps.run(mark, () => run.call(req))
        }
        finally { //回覆串流由處理函數建立者, 其出錯之事件仍屬處理步驟, 須照常處理
            isRunning = false
            if (isOuter) {
                let funs = ends.get(req)
                ends.delete(req)
                funs.forEach((fun) => fun())
            }
        }
    }

    //lates, 不採用之回覆(如已開啟之檔案), 請求結束後才交還hapi: 此時hapi只釋放之(執行其close)而不採用; 為串流者另當場關閉
    let lates = []

    req._setResponse = (res) => {
        let isStream = isOurs(req) && holdStream(res, true)
        if (!isRunning || !isLate(req) || res === req.response) { //相同者為關卡交還目前之回覆(見_genGuard之stopOver)
            set.call(req, res)
        }
        else {
            if (isStream) {
                closeStream(res.source)
            }
            lates.push(res)
        }
    }

    //exit為onRequest所得之結果, 其餘時候沒有或為例外
    req._reply = async (exit) => {
        if (!isOurs(req)) {
            return reply.call(req, exit)
        }
        if (req.params === null) { //尚未比對路由
            earlys.add(req)
        }
        let isStream = holdStream(exit, true)
        if (exit && req._isReplied === true) {
            if (isStream) {
                closeStream(exit.source)
            }
            lates.push(exit)
        }
        await steps.run(null, () => reply.call(req, exit))
        if (req.info.completed > 0) { //處理步驟結束時hapi必再呼叫一次本函數, 故不論兩者何者先結束, 皆於後者交還
            lates.forEach((res) => set.call(req, res))
        }
    }
}


export default keepReply
