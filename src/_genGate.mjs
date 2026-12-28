import getDiag from 'wsemi/src/getDiag.mjs'
import buildRoute from './_buildRoute.mjs'
import genBodyTimer from './_genBodyTimer.mjs'
import genFailMaker from './_genFailMaker.mjs'
import genGuard from './_genGuard.mjs'
import genOutlet from './_genOutlet.mjs'
import genReply from './_genReply.mjs'
import genReport from './_genReport.mjs'
import genStateOf from './_genStateOf.mjs'
import hasOuterExt from './_hasOuterExt.mjs'
import holdBody from './_holdBody.mjs'
import isKind from './_isKind.mjs'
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


//named, 執行fun, 拋錯時於訊息前加上所屬函數之名稱; toText為訊息之轉換函數
let named = (name, fun, toText = (v) => v) => {
    try {
        return fun()
    }
    catch (err) {
        throw new Error(`${name}: ${toText(err.message)}`)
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
 * @returns {Object} 回傳關卡物件{ attach, route, check, table, tokenOf, resultOf, genFail, log }
 */
function genGate(opt, limits) {
    let cfg = named('createServGate', () => readGateOpt(opt))
    let { funLog, logDetail } = cfg //getDiag自行讀取所收物件之各鍵(含原型上者), 故只交出讀取結果, 不交出opt
    let diag = getDiag({ funLog, logDetail }, { secrets: cfg.token === null ? [] : [cfg.token], safeKeys: ['kind', 'reason', 'reasonCode', 'route', 'status'] })

    let server = null
    let selfNames = new Set() //selfGuarded各路由之名稱
    let decls = new WeakMap() //gate.route所註冊之路由之settings物件 → 宣告; 路由是否經過關卡之唯一依據
    let refuseds = new WeakSet() //gate.route所拒絕而hapi已註冊(沒有取消註冊之作法)之路由之settings物件
    let policy = { hosts: cfg.allowedHosts, origins: cfg.allowedOrigins, external: false }

    let fails = new WeakMap()
    let stateOf = genStateOf()
    let { report, reportTask } = genReport({ cfg, diag })
    let isOwn = (req) => decls.has(req.route.settings)
    let reply = genReply({ cfg, policy, stateOf, report, isOwn })
    let bodyTimer = genBodyTimer({ stateOf, limits, report })
    let { deny, throwError, stopError, outlet, watchOnly, afterSend, resultOf } = genOutlet({ stateOf, report, reply, fails })
    let isRefused = (req) => refuseds.has(req.route.settings)
    let genRouteGuard = genGuard({ cfg, policy, stateOf, bodyTimer, deny, isRefused })

    //toNames, gate.attach之錯誤訊息所列之選項名稱, 改為包裝本套件者所給之名稱; 只用於程式常數, 不用於含路由名稱之部分
    let names = { external: cfg.nameExternal, selfGuarded: cfg.nameSelfGuarded }
    let toNames = (msg) => msg.replace(/opt\.(external|selfGuarded)( of gate\.attach)?/g, (m, key) => names[key] === `opt.${key}` ? m : names[key])

    //gateOf, 路由之宣告; 以settings物件之身分辨認(server.table()之列與req.route共用同一settings), 故以複製之設定另行註冊者或改寫settings.app皆不能冒充
    let gateOf = (route) => {
        return decls.get(route.settings) || (selfNames.has(nameRoute(route)) ? 'selfGuarded' : null)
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
            throw new Error(`${toNames('attach: invalid routes: must be registered with gate.route or listed in opt.selfGuarded of gate.attach, use opt.external for a server of others')} (${bads.join(', ')})`)
        }
        let olds = new Set(rows.map(nameRoute))
        let losts = [...selfNames].filter((v) => !olds.has(v))
        if (losts.length > 0) {
            throw new Error(`${toNames('attach: invalid opt.selfGuarded of gate.attach: must be registered routes')} (${losts.join(', ')})`)
        }
    }

    //denyNoPath, 請求目標不含路徑者, 比對路由之前即拒絕
    let denyNoPath = (req, h) => {
        return deny(req, h, 'badRequest', { reasonCode: 'noPath' })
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
                return deny(req, h, kind, { reasonCode: 'notAllowed' })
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
                return deny(req, h, 'undeclared', { reasonCode: 'undeclared', byServer: true })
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
            selfNames = new Set(selfGuarded.map(nameRoute))
            policy.external = external
        }, toNames)
        let warn = (text, reasonCode) => {
            diag(`[${cfg.tag}] ${text}`, cfg.funLog !== null ? { reasonCode } : undefined, undefined, 'warn') //主控台只有一行文字
        }
        if (cfg.usePublic) {
            warn(`no verification is set, anyone who can connect can use this service; set ${cfg.nameVerify} to require it`, 'noVerification')
        }
        if (policy.external) {
            warn('the gate only guards its own routes on the given server', 'externalOnly')
        }
    }

    let readDefs = (defs) => readRouteDefs(defs, { hasCan: cfg.can !== null, server })

    //check, 只檢查路由定義而不註冊; 與route為同一檢查, attach之前亦可使用
    let check = (defs) => {
        readDefs(defs)
    }

    let route = (defs) => {
        if (server === null) {
            throw new Error('route: the gate must be attached to a server before gate.route')
        }

        //整批先檢查並組成完, 才開始註冊
        let owns = new Map() //needPass函數 → 其定義, 供註冊後找出各路由
        let routes = readDefs(defs).flatMap((def) => {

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

        //news, 本次註冊之各路由, 由hapi之route事件取得(註冊每條時同步發出, 所給者即server.table()之列); 不比對整個server.table(), 使逐條註冊之耗時不隨既有之路由數增加
        let news = []
        let onRoute = (row) => news.push(row)
        let bads = []
        server.events.on('route', onRoute)
        try {
            server.route(routes)
        }
        finally { //中途被hapi拒絕時, 前面幾條已註冊
            server.events.removeListener('route', onRoute)
            for (let row of news) {
                let [first = {}] = row.settings.pre || []
                let def = owns.get(first.method)
                if (def === undefined || !namesOf(def, server.realm.modifiers.route).includes(nameRoute(row))) {
                    continue
                }
                if (hasOuterExt(row.settings)) {
                    refuseds.add(row.settings)
                    bads.push(nameRoute(row))
                }
                else {
                    decls.set(row.settings, def.gate)
                }
            }
        }
        if (bads.length > 0) {
            throw new Error(`route: invalid server: server.rules and the defaults of a handler must not give ext, use options.ext or server.ext (${bads.join(', ')})`)
        }
    }

    //log, 與請求無關之失敗(如定時工作)之紀錄; 於使用端之例外處理內呼叫, 故永不拋錯
    let log = (kind, err) => {
        reportTask(isKind(kind) ? kind : 'unknown', err)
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
        check,
        table,
        tokenOf: (req) => readToken(req, cfg.tokenHeader),
        resultOf: (req) => ({ gate: gateOf(req.route), ...resultOf(req) }),
        genFail: genFailMaker(fails),
        log,
    }
}


export default genGate
