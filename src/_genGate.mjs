import getDiag from 'wsemi/src/getDiag.mjs'
import buildRoute from './_buildRoute.mjs'
import genBodyTimer from './_genBodyTimer.mjs'
import genFailMaker from './_genFailMaker.mjs'
import genGuard from './_genGuard.mjs'
import genOutlet from './_genOutlet.mjs'
import genReply from './_genReply.mjs'
import genReport from './_genReport.mjs'
import genStateOf from './_genStateOf.mjs'
import holdBody from './_holdBody.mjs'
import isNoPath from './_isNoPath.mjs'
import isSpecial from './_isSpecial.mjs'
import judgeSource from './_judgeSource.mjs'
import keepClose from './_keepClose.mjs'
import keepReply, { isEarly } from './_keepReply.mjs'
import nameRoute from './_nameRoute.mjs'
import readAttachArgs from './_readAttachArgs.mjs'
import readGateOpt from './_readGateOpt.mjs'
import readRouteDefs from './_readRouteDefs.mjs'
import readToken from './_readToken.mjs'
import textVhost from './_textVhost.mjs'


//named, 執行fun, 拋錯時於訊息前加上所屬函數之名稱
let named = (name, fun) => {
    try {
        return fun()
    }
    catch (err) {
        throw new Error(`${name}: ${err.message}`)
    }
}


//namesOf, 一條定義所註冊之各路由之名稱; 伺服器為外掛內者, hapi於路徑前加上外掛之prefix, 並以外掛之vhost取代
//使用端可於hapi之route事件內複製關卡之路由設定而另行註冊, 其pre與關卡之路由相同, 故須另比對名稱
let namesOf = ({ method, path, vhost }, plugin) => {
    let full = plugin.prefix ? plugin.prefix + (path === '/' ? '' : path) : path
    return [].concat(method).map((m) => nameRoute({ method: m, path: full, vhost: plugin.vhost ?? vhost }))
}


/**
 * 產生關卡(內部實作, 供createServGate與測試共用)
 *
 * @param {Object} opt 輸入選項物件, 見createServGate
 * @param {Object} limits 輸入本體時限物件{ grace, special, discard }, 毫秒; createServGate固定給_bodyLimits, 測試給較短者
 * @returns {Object} 回傳關卡物件{ attach, route, table, tokenOf, resultOf, genFail }
 */
function genGate(opt, limits) {
    let cfg = named('createServGate', () => readGateOpt(opt))
    let { funLog, logDetail } = cfg //getDiag自行讀取所收物件之各鍵(含原型上者), 故只交出讀取結果, 不交出opt
    let diag = getDiag({ funLog, logDetail }, { secrets: cfg.token === null ? [] : [cfg.token], safeKeys: ['kind', 'reason', 'route', 'status'] })

    let server = null
    let selfNames = [] //selfGuarded各路由之名稱
    let decls = new WeakMap() //gate.route所註冊之路由之settings物件 → 宣告; 路由是否經過關卡之唯一依據
    let policy = { hosts: cfg.allowedHosts, origins: cfg.allowedOrigins, external: false }

    let fails = new WeakMap()
    let stateOf = genStateOf()
    let report = genReport({ cfg, diag })
    let isOwn = (req) => decls.has(req.route.settings)
    let reply = genReply({ cfg, policy, stateOf, report, isOwn })
    let bodyTimer = genBodyTimer({ stateOf, limits, report })
    let { deny, throwError, stopError, outlet, watchOnly, afterSend, resultOf } = genOutlet({ stateOf, report, reply, fails })
    let genRouteGuard = genGuard({ cfg, policy, stateOf, bodyTimer, deny })

    //gateOf, 路由之宣告; 以settings物件之身分辨認(server.table()之列與req.route共用同一settings), 故以複製之設定另行註冊者或改寫settings.app皆不能冒充
    let gateOf = (route) => {
        return decls.get(route.settings) || (selfNames.includes(nameRoute(route)) ? 'selfGuarded' : null)
    }

    //listRoutes, 伺服器上實際註冊之全部路由; hapi對有多個vhost之路由會重複列出, 故去除重複
    let listRoutes = () => {
        return Array.from(new Set(server.table()))
    }

    //checkRoutes, 啟動前檢查伺服器上全部路由皆有宣告, 且selfGuarded所列皆已註冊
    let checkRoutes = () => {
        let rows = listRoutes()
        let bads = rows.filter((r) => gateOf(r) === null).map(nameRoute)
        if (bads.length > 0) {
            throw new Error(`attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others (${bads.join(', ')})`)
        }
        let names = rows.map(nameRoute)
        let losts = selfNames.filter((v) => !names.includes(v))
        if (losts.length > 0) {
            throw new Error(`attach: invalid opt.selfGuarded of gate.attach: must be registered routes (${losts.join(', ')})`)
        }
    }

    //denyNoPath, 請求目標不含路徑者, 比對路由之前即拒絕
    let denyNoPath = (req, h) => {
        return deny(req, h, 'badRequest', { reason: 'the request target has no path' })
    }

    //guardServer, 自建伺服器: 關卡負責整個伺服器, 含未知路徑、預檢與未宣告之路由
    let guardServer = (srv) => {
        try {
            srv.ext('onPreStart', checkRoutes)
        }
        catch (err) { //hapi於initialize之後不接受onPreStart, 掛入亦不會執行啟動檢查
            throw new Error('invalid server: must be a hapi server that is not started')
        }
        srv.ext('onRequest', (req, h) => {
            stateOf(req).entered = true
            keepReply(req, () => true)
            if (req.response !== null) { //使用端先註冊之非同步onRequest進行中, 回覆已開始交出
                return h.continue
            }
            let kind = judgeSource(policy, req)
            if (kind !== '') {
                return deny(req, h, kind, { reason: 'not in the allow list' })
            }
            if (isNoPath(req)) {
                return denyNoPath(req, h)
            }
            bodyTimer.startSpecial(req)
            return h.continue
        })
        srv.ext('onPreAuth', (req, h) => {
            let gate = gateOf(req.route)
            if (gate === null) {
                return deny(req, h, 'undeclared', { reason: 'the route is not declared', byServer: true })
            }
            if (gate === 'selfGuarded') { //關卡之路由於放行時處理, 見_genGuard
                holdBody(req)
            }
            return h.continue
        })
        srv.ext('onPreResponse', (req, h) => {
            //關卡之路由由路由層之出口處理; selfGuarded之錯誤由註冊它的套件負責
            let isOurs = isSpecial(req) || isEarly(req) || gateOf(req.route) === null
            let { released } = stateOf(req) //已於onRequest拒絕而尚未送出, 回覆即先行交出者, 仍以該拒絕回覆
            if (isEarly(req) && released === null && req.response.variety === 'stream') { //使用端於attach後註冊之onRequest所回覆者
                return watchOnly(req, h)
            }
            if (!isOurs || !req.response.isBoom) {
                return h.continue
            }
            return released === null ? outlet(req, h) : keepClose(req, req.response, released)
        })
    }

    let attach = (srv, optAttach) => {
        named('attach', () => {
            if (server !== null) {
                throw new Error('the gate is already attached to a server')
            }
            let { external, selfGuarded } = readAttachArgs(srv, optAttach)
            if (external) {
                //請求目標沒有路徑者不屬任何路由, 於此拒絕; 其餘請求原樣通過
                srv.ext('onRequest', (req, h) => {
                    keepReply(req, isOwn)
                    return isNoPath(req) ? denyNoPath(req, h) : h.continue
                })
            }
            else {
                guardServer(srv)
            }
            server = srv
            selfNames = selfGuarded.map(nameRoute)
            policy.external = external
        })
        let safe = cfg.funLog !== null ? {} : undefined //funLog之第二引數恆為物件, 使用端可直接取其各鍵
        if (cfg.usePublic) {
            diag(`[${cfg.tag}] no verification is set, anyone who can connect can use this service; set ${cfg.nameVerify} to require it`, safe, undefined, 'warn')
        }
        if (policy.external) {
            diag(`[${cfg.tag}] the gate only guards its own routes on the given server`, safe, undefined, 'warn')
        }
    }

    let route = (defs) => {
        if (server === null) {
            throw new Error('route: the gate must be attached to a server before gate.route')
        }

        //整批先檢查並組成完, 才開始註冊
        let owns = new Map() //needPass函數 → 其定義, 供註冊後找出各路由
        let routes = readRouteDefs(defs, { hasCan: cfg.can !== null, server }).flatMap((def) => {

            let decl = { gate: def.gate }

            //needPass, 每條定義各建一個: 不是由本宣告放行者處理函數不執行(路由之onPreAuth若因任何原因沒有執行, 此為第二道保險); 本體已收完, 清除時限
            let needPass = (req) => {
                if (stateOf(req).passed !== decl) {
                    throw new Error('the request did not pass the gate')
                }
                stateOf(req).handed = true
                bodyTimer.clear(req)
                return null
            }
            owns.set(needPass, def)
            let exts = { onPreAuth: genRouteGuard(decl), onPreResponse: outlet, onPostResponse: afterSend }
            return buildRoute(def, { cfg, policy, server, needPass, throwError, stopError, exts })
        })

        let olds = new Set(server.table())
        try {
            server.route(routes)
        }
        finally { //中途被hapi拒絕時, 前面幾條已註冊
            for (let row of server.table().filter((v) => !olds.has(v))) {
                let [first = {}] = row.settings.pre || []
                let def = owns.get(first.method)
                if (def !== undefined && namesOf(def, server.realm.modifiers.route).includes(nameRoute(row))) {
                    decls.set(row.settings, def.gate)
                }
            }
        }
    }

    let table = () => {
        if (server === null) {
            throw new Error('table: the gate must be attached to a server before gate.table')
        }
        return listRoutes().map((r) => ({ method: r.method.toUpperCase(), path: r.path, vhost: textVhost(r.settings.vhost), gate: gateOf(r) }))
    }

    return {
        attach,
        route,
        table,
        tokenOf: (req) => readToken(req, cfg.tokenHeader),
        resultOf: (req) => ({ gate: gateOf(req.route), ...resultOf(req) }),
        genFail: genFailMaker(fails),
    }
}


export default genGate
