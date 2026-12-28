import countHeader from './_countHeader.mjs'
import isOrigin from './_isOrigin.mjs'
import isOtherTarget from './_isOtherTarget.mjs'
import parseHost from './_parseHost.mjs'


//isSameHost, Origin之主機與埠是否等於Host標頭; 不比對http或https(放在TLS代理後面時, 本服務看到的是http), 但預設埠依Origin之協定視為相同
let isSameHost = (origin, host) => {
    if (!isOrigin(origin) || parseHost(host) === null) {
        return false
    }
    let u = new URL(origin)
    try {
        return new URL(`${u.protocol}//${host}`).host === u.host
    }
    catch (err) {
        return false //埠超出範圍等
    }
}


/**
 * 判定請求之來源(Host與Origin)
 *
 * @param {Object} policy 輸入來源規則物件
 * @param {Array|null} policy.hosts 輸入允許之主機名稱陣列(小寫, 不含埠), null為不比對
 * @param {Array|String|null} policy.origins 輸入允許之來源陣列(可含'self')或'*', null為未設定
 * @param {Boolean} policy.external 輸入是否為外部伺服器布林值: 未設定origins時, 外部伺服器不檢查, 自建伺服器一律拒絕帶Origin者
 * @param {Object} req 輸入hapi之request物件
 * @returns {String} 回傳空字串為允許, 否則為失敗種類'badHost'或'badOrigin'
 */
function judgeSource({ hosts, origins, external }, req) {
    let { host = req.headers[':authority'], origin } = req.headers //HTTP/2沒有Host標頭時改看:authority

    //Host, 兩個以上之Host標頭一律拒絕: 前面有代理時, 代理與本服務可能各看到不同的值
    if (countHeader(req, 'host') > 1) {
        return 'badHost'
    }
    if (isOtherTarget(req, host)) {
        return 'badHost'
    }
    if (hosts !== null && !hosts.includes(parseHost(host))) {
        return 'badHost'
    }

    //Origin, 沒有此標頭者(命令列、伺服器間之呼叫)通過
    if (origin === undefined || origins === '*') {
        return ''
    }
    if (origins === null) {
        return external ? '' : 'badOrigin'
    }
    if (origin !== 'self' && origins.includes(origin)) { //清單各項除'self'外, 皆已於讀取選項時檢查為來源文字
        return ''
    }
    if (origins.includes('self') && isSameHost(origin, host)) {
        return ''
    }
    return 'badOrigin'
}


export default judgeSource
