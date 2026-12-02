const cds = require('@sap/cds');
const { SELECT, INSERT, UPDATE, DELETE } = cds.ql;
const { executeHttpRequest } = require('@sap-cloud-sdk/http-client');

class CommonUtils {
    constructor() {
    }

    /**
     * 带重试机制的 HTTP 请求（自动处理 5xx + 网络超时 + 连接重置）
     * 4xx（含 404 数据不存在）不重试，调用方需在业务层将其视为"校验通过"
     * @param {Object} destinationConfig - 目的地配置
     * @param {Object} requestConfig - 请求配置
     * @param {number} maxRetries - 最大重试次数（默认 3）
     * @param {number} retryDelay - 重试间隔毫秒（默认 5000）
     * @param {number} timeout - 单次请求超时毫秒（默认 60000），防止 SAP 无响应时永久挂起
     * @returns {Promise<Object>} - 请求结果
     */
    async executeHttpRequestWithRetry(destinationConfig, requestConfig, maxRetries = 3, retryDelay = 5000, timeout = 60000) {
        let lastError = null;

        // 强制超时包装：独立于 SDK 内部 timeout，确保请求绝不会永久挂起
        const withTimeout = (promise, ms, label) =>
            Promise.race([
                promise,
                new Promise((_, reject) =>
                    setTimeout(() => reject(Object.assign(new Error(`请求强制超时(${label}): ${ms}ms 未响应`), { code: 'FORCE_TIMEOUT' })), ms)
                )
            ]);

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const method = requestConfig.method || 'GET';
            const url = requestConfig.url || '';
            const attemptStart = Date.now();
            try {
                console.log(`[CommonUtils.executeHttpRequestWithRetry] 请求开始: ${method} ${url} (第 ${attempt}/${maxRetries} 次, timeout=${timeout}ms)`);
                // 双层超时：SDK 内部 timeout + Promise.race 强制超时
                const sdkPromise = executeHttpRequest(
                    destinationConfig,
                    { ...requestConfig, timeout }
                );
                const result = await withTimeout(sdkPromise, timeout, `${method} ${url}`);
                const duration = Date.now() - attemptStart;
                const status = result.status;

                console.log(`[CommonUtils.executeHttpRequestWithRetry] 请求完成: ${method} ${url} -> ${status} (耗时 ${duration}ms)`);

                // 5xx 服务器错误 → 重试；重试完也直接 return result，让业务层解析 SAP 原始错误
                if (status >= 500 && status < 600) {
                    if (attempt < maxRetries) {
                        console.warn(`[CommonUtils.executeHttpRequestWithRetry] HTTP ${status} 错误，第 ${attempt} 次，${retryDelay}ms 后重试...`);
                        await new Promise(resolve => setTimeout(resolve, retryDelay));
                        continue;
                    }
                    console.warn(`[CommonUtils.executeHttpRequestWithRetry] HTTP ${status} 重试 ${maxRetries} 次仍失败，直接返回`);
                }

                // 2xx / 4xx / 5xx → 全部直接返回（validateStatus:true 时 4xx/5xx 都能走到这里）
                return result;
            } catch (error) {
                const duration = Date.now() - attemptStart;
                const status = error.status || error.response?.status || 0;
                const isTimeout = error.code === 'FORCE_TIMEOUT'
                    || error.code === 'ECONNABORTED'
                    || error.code === 'ETIMEDOUT'
                    || error.message?.toLowerCase().includes('timeout')
                    || error.message?.toLowerCase().includes('etimedout')
                    || error.message?.toLowerCase().includes('connection reset');
                const isRetryable = isTimeout || (status >= 500 && status < 600);

                console.error(`[CommonUtils.executeHttpRequestWithRetry] 请求异常: ${method} ${url}, 第 ${attempt} 次, 耗时 ${duration}ms, status=${status || 'N/A'}, isTimeout=${isTimeout}, 错误: ${error.message}`);

                if (isRetryable) {
                    if (attempt < maxRetries) {
                        console.warn(`[CommonUtils.executeHttpRequestWithRetry] ${isTimeout ? '网络超时/强制超时' : `HTTP ${status}`}，第 ${attempt} 次，${retryDelay}ms 后重试...`);
                        await new Promise(resolve => setTimeout(resolve, retryDelay));
                        lastError = error;
                        continue;
                    }
                }

                // 非重试性错误（404/400 CSRF 缺失/SAP 业务报错 等）立即抛出
                throw error;
            }
        }

        throw lastError || new Error('HTTP 请求失败');
    }

    /**
     * 根据空间名称获取对应的 SAP 目标系统
     * @returns {string} 目标系统名称
     */
    getDestinationName() {
        try {
            // 从环境变量获取空间名称
            const vcapApplication = JSON.parse(process.env.VCAP_APPLICATION || '{}');
            const spaceName = vcapApplication.space_name || '';
            
            // 根据空间名称选择目标系统
            let destinationName;
            if (spaceName.toUpperCase().includes('PRD')) {
                destinationName = 'ES_API_PRD';
            } else {
                destinationName = 'ES_API';
            }
            
            // 打印空间名称和目标系统
            console.log(`[CommonUtils.getDestinationName] 空间名称: '${spaceName}', 目标系统: '${destinationName}'`);
            
            return destinationName;
        } catch (error) {
            console.warn('[CommonUtils.getDestinationName] 获取空间名称失败，使用默认目标系统:', error.message);
            return 'ES_API';
        }
    }

    /**
     * 根据 readsteps 读取之前步骤的 objkey
     * @param {string} zrfcLogid - 多步ID
     * @param {string} zrfcid - 业务流程ID
     * @param {string} readsteps - 读取步骤编号
     * @param {string} currentCanum - 当前步骤编号（用于默认计算上一步骤）
     * @returns {Promise<string|null>} objkey
     */
    async getPreviousStepObjkey(zrfcLogid, zrfcid, readsteps, currentCanum) {
        let objkey = null;
        let readSteps = readsteps;
        
        if (!readSteps) {
            // 如果读取步骤编号为空，默认读取上一步骤的对象号
            const prevStepNum = parseInt(currentCanum) - 10;
            readSteps = prevStepNum > 0 ? prevStepNum.toString() : null;
        }

        if (readSteps) {
            try {
                // 查询多步执行日志表，获取指定步骤的对象号
                const MultistepLog = cds.entities['com.sap.zictm.MultistepLog'];
                const log = await cds.run(
                    SELECT.one.from(MultistepLog)
                        .columns(['objkey'])
                        .where({ zrfc_logid: zrfcLogid, zrfcid, canum: readSteps })
                );
                if (log) {
                    objkey = log.objkey;
                }
            } catch (error) {
                console.error('CommonUtils.getPreviousStepObjkey 执行失败:', error);
            }
        }

        return objkey;
    }

    /**
     * 根据 zdfjy 和 canum 查找 MPTStepConfig 配置
     * @param {string} zdfjy - 多方交易类型ID
     * @param {number} canum - 步骤编号
     * @returns {Promise<Object|null>} 配置对象
     */
    async getMPTStepConfig(zdfjy, canum) {
        
        if (!zdfjy || !canum) {
            return null;
        }
        
        try {
            const MPTStepConfig = cds.entities['com.sap.zictm.MPTStepConfig'];
            
            const config = await cds.run(
                SELECT.one.from(MPTStepConfig)
                    .where({ zdfjy, canum })
            );
            
            return config || null;
        } catch (error) {
            return null;
        }
    }

    /**
     * 根据 zdfjy 查找 MPTTypeConfig 配置
     * @param {string} zdfjy - 多方交易类型ID
     * @returns {Promise<Object|null>} 配置对象
     */
    async getMPTTypeConfig(zdfjy) {
        if (!zdfjy) {
            return null;
        }
        
        try {
            const MPTTypeConfig = cds.entities['com.sap.zictm.MPTTypeConfig'];
            const config = await cds.run(
                SELECT.one.from(MPTTypeConfig)
                    .where({ zdfjy })
            );
            return config || null;
        } catch (error) {
            return null;
        }
    }

    /**
     * 根据 zrfcid 查找 ProcessConfig 配置
     * @param {string} zrfcid - 业务流程ID
     * @returns {Promise<Object|null>} 配置对象
     */
    async getProcessConfig(zrfcid) {
        try {
            const ProcessConfig = cds.entities['com.sap.zictm.ProcessConfig'];
            const config = await cds.run(
                SELECT.one.from(ProcessConfig)
                    .where({ zrfcid })
            );
            return config || null;
        } catch (error) {
            console.error(`[CommonUtils.getProcessConfig] 查询业务流程配置失败, zrfcid: ${zrfcid}, 错误: ${error.message}`);
            throw new Error(`查询业务流程配置失败: ${error.message}`);
        }
    }

    /**
     * 根据 zrfcid 获取业务表名
     * @param {string} zrfcid - 业务流程ID
     * @param {boolean} [useTable1] - 是否获取业务表1（可选）
     * @param {boolean} [useTable2] - 是否获取业务表2（可选）
     * @param {boolean} [useTable3] - 是否获取业务表3（可选）
     * @returns {Promise<string|Array|null>} 业务表名或业务表名数组
     */
    async getBusinessTableName(zrfcid, useTable1, useTable2, useTable3) {
        const config = await this.getProcessConfig(zrfcid);
        if (!config) {
            return null;
        }

        const tables = [];
        if (useTable1 === true) {
            tables.push(config.businessTable1);
        }
        if (useTable2 === true) {
            tables.push(config.businessTable2);
        }
        if (useTable3 === true) {
            tables.push(config.businessTable3);
        }

        if (tables.length === 0) {
            return config.businessTable1 || null;
        } else if (tables.length === 1) {
            return tables[0] || null;
        } else {
            return tables.filter(Boolean);
        }
    }

    /**
     * 读取业务表数据
     * @param {string} tableName - 业务表名
     * @param {string} objkey - 对象键
     * @param {string} keyField - 键字段名（默认为 SalesOrder）
     * @returns {Promise<Array>} 业务数据列表
     */
    async getBusinessData(tableName, objkey, keyField = 'SalesOrder') {
        try {
            const entity = cds.entities[`com.sap.zictm.${tableName}`];
            if (!entity) {
                console.error(`业务表不存在: ${tableName}`);
                return [];
            }

            const businessData = await cds.run(
                SELECT.from(entity)
                    .where({ [keyField]: objkey })
            );

            return businessData || [];
        } catch (error) {
            console.error('CommonUtils.getBusinessData 执行失败:', error);
            return [];
        }
    }

    /**
     * 判断是否为服务类物料/虚拟物料
     * 这类物料无实物，不产生采购/交货/生产/定价行，各单据步骤需跳过
     * 兼容业务表 Material / Product 字段及 SAP 前导零格式
     */
    isServiceMaterial(item) {
        if (!item) return false;
        const materialNo = String(item.Material || item.Product || '').trim().replace(/^0+/, '');
        const serviceMaterials = [
            '50199998', '50199999',
            '10120518', '10120524',
            '60100001', '60100002', '60100003', '60100004',
            '60100005', '60100006', '60100007'
        ];
        return serviceMaterials.includes(materialNo);
    }
}

module.exports = CommonUtils;