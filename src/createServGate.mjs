import bodyLimits from './_bodyLimits.mjs'
import genGate from './_genGate.mjs'


/**
 * 建立hapi伺服器之關卡: 每條路由寫明誰能使用, 請求先過關卡才讀本體、才執行處理函數, 失敗一律由同一個出口回覆
 *
 * 使用順序固定為: createServGate → gate.attach(server) → gate.route(定義) → server.start()
 *
 * 設定不合時同步拋錯, 訊息只含鍵名與規定, 不含輸入值; undefined與null視為未給, 表列以外之鍵一律拒絕
 *
 * opt.token、opt.verify、opt.usePublic: true三者須恰給其一
 *
 * 路由定義之gate鍵為下列之一, 其餘於註冊時拋錯:
 * 'public'任何人可用; 'login'須通過opt.token或opt.verify; { can: 名稱 }另須通過opt.can;
 * { check: 函數 }由該函數取代opt.token、opt.verify與opt.can(usePublic為true時亦執行): 引數與時限同opt.verify, 等候後恰為true才通過, 回傳{ reply: { status, body, headers } }者以其內容回覆(status為200或400至599, 預設401; body為純物件; headers只收retry-after與allow), 其餘值、拋錯、逾時為401
 *
 * @param {Object} opt 輸入設定物件
 * @param {String} [opt.token] 輸入權杖字串, 1至4096個可見ASCII字元、無空白(空字串亦為無效), 請求所帶之權杖與其相符才通過; 無效時拋錯
 * @param {Function} [opt.verify] 輸入驗證函數({ token, method, path, req }) => Boolean或Promise, 等候後恰為true才通過; 此時本體尚未讀取; 無效時拋錯
 * @param {Function} [opt.can] 輸入授權函數({ name, token, method, path, req }) => Boolean或Promise, 於驗證通過後對宣告{ can: name }之路由呼叫, 恰為true才通過; 無效時拋錯
 * @param {Boolean} [opt.usePublic=false] 輸入是否明示不設驗證布林值, 為true時任何連得到者皆可使用, 並於attach時提示; 無效時拋錯
 * @param {String} [opt.nameVerify='opt.token or opt.verify'] 輸入提示中請使用者設定之選項名稱字串, 供包裝本套件者代入自己的選項名稱; 無效時用預設
 * @param {String} [opt.nameExternal='opt.external'] 輸入attach與啟動檢查之錯誤訊息所列external之選項名稱字串, 供包裝本套件者代入自己的選項名稱; 無效時用預設
 * @param {String} [opt.nameSelfGuarded='opt.selfGuarded'] 輸入attach與啟動檢查之錯誤訊息所列selfGuarded之選項名稱字串, 供包裝本套件者代入自己的選項名稱; 無效時用預設
 * @param {String} [opt.tokenHeader='authorization'] 輸入權杖標頭名稱字串, authorization只接受Bearer; 其他標頭取整個值, 只去除頭尾之空格與Tab, 其間可有空白與非ASCII字元; 同一標頭出現兩次以上者視為沒有權杖(HTTP/2之cookie可拆成數個標頭, 取接回之值); 無效時拋錯
 * @param {Integer} [opt.checkTimeoutMs=10000] 輸入opt.verify、opt.can與路由宣告{ check }之函數各自之時限毫秒整數, 1至2147483647, 可為數字字串; 無效時用預設
 * @param {Array} [opt.allowedHosts] 輸入允許之Host陣列, 各項為主機名稱或IP(IPv6須加中括號, 可帶埠但不比對; 寫法依網址之規則正規化後才比對), 未給則不比對; 無效時拋錯
 * @param {Array|String} [opt.allowedOrigins] 輸入允許之來源, '*'或由'self'與來源(如'https://a.b:8080', 或自訂協定之'app://main')組成之陣列, Origin為null者不可列入, 含'self'者須一併給allowedHosts; 未給時自建伺服器拒絕帶Origin之請求、外部伺服器不檢查; 無效時拋錯
 * @param {Function} [opt.toReply] 輸入失敗本體之轉換函數({ kind, status, msg, can, data }) => 純物件, 須同步; 拋錯或回傳其他型別時改用內建形狀{ err, code, data }; 無效時用內建形狀
 * @param {String} [opt.tag='w-serv-gate'] 輸入紀錄之前綴字串; 無效時用預設
 * @param {Function} [opt.funLog] 輸入紀錄函數(label, safe, detail), 有給則全部失敗與attach之警告皆交給它而不寫主控台; safe含原因之固定代碼reasonCode(警告者只有此鍵), 沒有例外者detail為undefined, 狀態碼為4xx之例外只給name、message、code與呼叫位置; 無效時寫主控台
 * @param {Boolean} [opt.logDetail=false] 輸入主控台是否輸出例外本身(遮罩後, 與摘要併為一個物件)布林值, 恰為true才生效
 * @returns {Object} 回傳關卡物件{ attach, route, check, table, tokenOf, resultOf, genFail, log }: attach(server, { external, selfGuarded })掛到伺服器(有其他鍵即拋錯), route(定義或其陣列)註冊路由, check(定義或其陣列)只檢查而不註冊(attach之前亦可), table()取全部路由與其宣告, tokenOf(req)取請求所帶之權杖, resultOf(req)取請求結果{ gate, kind, status }(kind為空字串只表示關卡沒有記到失敗, 成敗看status; 回覆開始送出後才失敗者, status可能與送出者不同, 以kind為準), genFail(kind, status, msg, { data, cause })建立可對外之失敗(第四個引數之其他鍵忽略; 於options.validate之各函數內拋出者無效, 須寫於options.validate.failAction), log(kind, err)記錄與請求無關之失敗(與請求之失敗共用funLog、logDetail與遮罩, 永不拋錯)
 * @example
 * import Hapi from '@hapi/hapi'
 * import createServGate from 'w-serv-gate'
 *
 * let gate = createServGate({ token: process.env.MY_TOKEN })
 * let server = Hapi.server({ port: 8080, host: '127.0.0.1' })
 * gate.attach(server)
 * gate.route([
 *     { method: 'GET', path: '/health', gate: 'public', handler: () => ({ status: 'ok' }) },
 *     { method: 'GET', path: '/me', gate: 'login', handler: () => ({ id: 'me' }) },
 * ])
 * await server.start()
 * // GET /health => 200 {"status":"ok"}
 * // GET /me (沒有帶Authorization: Bearer <MY_TOKEN>) => 401 {"err":"unauthorized","code":"unauthorized"}
 *
 */
function createServGate(opt) {
    return genGate(opt, bodyLimits)
}


export default createServGate
