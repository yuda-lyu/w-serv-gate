//紀錄之原因: 固定代碼(reasonCode)與其說明文字(reason); 使用端以代碼分辨原因, 文字供人閱讀
//代碼一經發布即不改名; 新增原因時於此加一列, 各站點只寫代碼


let reasons = {

    //關卡之拒絕
    notAllowed: 'not in the allow list',
    noPath: 'the request target has no path',
    undeclared: 'the route is not declared',
    routeRefused: 'the route is refused by gate.route',
    noToken: 'no token',
    wrongToken: 'wrong token',
    verifyFalse: 'verify returned false',
    verifyThrew: 'verify threw',
    verifyTimeout: 'verify is not finished in time',
    verifyBadValue: 'verify returned a value other than true or false',
    canFalse: 'can returned false',
    canThrew: 'can threw',
    canTimeout: 'can is not finished in time',
    canBadValue: 'can returned a value other than true or false',
    checkFalse: 'the check of the route returned false',
    checkReply: 'the check of the route returned a reply',
    checkThrew: 'the check of the route threw',
    checkTimeout: 'the check of the route is not finished in time',
    checkBadValue: 'the check of the route returned a value other than true, false or a valid { reply }',
    badHeaders: 'refused by headers',
    gateThrew: 'the gate threw',

    //hapi之拒絕與路由函數之失敗
    hapiRefused: 'refused by hapi',
    badPath: 'the path can not be decoded',
    genFail: 'genFail',
    thrown: 'thrown',
    thrownLate: 'thrown after the request is over',
    serverTimeout: 'timeout.server reached',
    bodyNotReceived: 'the body is not received in time',

    //回覆
    streamEnded: 'the stream is already ended',
    streamClosed: 'the stream is closed before its end',
    notSerializable: 'the reply is not serializable',
    notSent: 'the reply can not be sent',
    connectionEnded: 'the connection is ended before the reply is sent',
    toReplyFailed: 'toReply failed',
    dataNotSerializable: 'data is not serializable',

}


export default reasons
