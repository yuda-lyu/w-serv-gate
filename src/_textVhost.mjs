/**
 * 將路由之vhost轉為固定文字(排序、逗號相接), 供比對與顯示
 *
 * 保留大小寫: hapi以Host標頭之原文比對vhost, 只差大小寫者為兩條不同之路由
 *
 * @param {String|Array} [vhost] 輸入vhost字串或字串陣列
 * @returns {String} 回傳文字, 沒有vhost時為空字串
 */
function textVhost(vhost = []) {
    return [].concat(vhost).map(String).sort().join(',') //型別不合者由hapi拒絕
}


export default textVhost
