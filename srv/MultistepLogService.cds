using { com.sap.zictm as db } from '../db/schema';
using { Core, Common } from '@sap/cds/common';

service MultistepLogService {
    // 头表（带重推/关闭动作）
    entity MultistepHeadLog @readonly as projection on db.MultistepHeadLog actions {
        action retryStep() returns MultistepHeadLog;
        action closeStep() returns MultistepHeadLog;
        action updateStepCodes(canums: array of Integer, code: String) returns Integer;  
    };
    
    // 明细表
    @readonly
    entity MultistepLog as projection on db.MultistepLog;
}
