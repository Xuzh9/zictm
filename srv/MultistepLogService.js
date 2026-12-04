const cds = require('@sap/cds');
const { SELECT } = cds.ql;
const RetryHandler = require('./handlers/RetryHandler');

const retryHandler = new RetryHandler();

module.exports = srv => {
    const { MultistepLog, MultistepHeadLog } = srv.entities;

    // 自定义 READ 处理，按日志ID + 步骤编号排序
    srv.on('READ', MultistepLog, async (req) => {
        // 移除分页，先获取全部数据
        const { limit, offset } = req.query.SELECT;
        delete req.query.SELECT.limit;
        delete req.query.SELECT.offset;

        let results = await cds.run(req.query);

        // 确保 results 是数组
        if (!Array.isArray(results)) {
            results = results ? [results] : [];
        }

        // 先按日志ID排序，再按步骤编号排序
        results.sort((a, b) => {
            if (a.zrfc_logid !== b.zrfc_logid) {
                return a.zrfc_logid < b.zrfc_logid ? -1 : 1;
            }
            return a.canum - b.canum;
        });

        // 手动处理分页
        if (limit && offset) {
            const skip = offset.val || 0;
            const top = limit.rows?.val || limit.val || 1000;
            results = results.slice(skip, skip + top);
        }

        return results;
    });
    // 批量修改步骤状态（对应 zrfc_logid 下多个 canum 的 code，只改明细不动头表）
    // 用法: POST .../MultistepHeadLog(<zrfc_logid>)/updateStepCodes
    //       body: {"canums": [60, 70, 80], "code": "S"}
    // 返回: 受影响行数
    srv.on('updateStepCodes', MultistepHeadLog, async (req) => {
        const targetKey = req.params[0];
        if (!targetKey) return req.error(400, '请选择数据');

        const zrfcLogid = targetKey.zrfc_logid;
        const { canums, code } = req.data || {};

        // 校验参数
        if (!canums || !Array.isArray(canums) || canums.length === 0) {
            return req.error(400, '参数 canums 必须是步骤编号数组，如 [60, 70, 80]');
        }
        if (!code || typeof code !== 'string' || code.length > 2) {
            return req.error(400, '参数 code 必须是1-2位字符串，如 S/E/P/C');
        }

        console.log('[MultistepLogService] updateStepCodes - zrfcLogid:', zrfcLogid,
                    ', canums:', JSON.stringify(canums), ', code:', code);

        try {
            const MultistepLog = cds.entities['com.sap.zictm.MultistepLog'];
            const result = await cds.run(
                UPDATE(MultistepLog)
                    .set({ code })
                    .where({ zrfc_logid: zrfcLogid, canum: { in: canums } })
            );
            const affected = result.affectedRows ?? 0;
            console.log('[MultistepLogService] updateStepCodes 完成, 影响行数:', affected);
            return affected;
        } catch (error) {
            console.error('[MultistepLogService] updateStepCodes 失败:', error.message);
            return req.error(500, error.message);
        }
    });

    // 在头表 MultistepHeadLog 上注册重推 action
    srv.on('retryStep', MultistepHeadLog, async (req) => {
        const targetKey = req.params[0];
        if (!targetKey) return req.error(400, '请选择数据');

        const zrfcLogid = targetKey.zrfc_logid;

        console.log('[MultistepLogService] 收到重推请求 - zrfcLogid:', zrfcLogid);

        try {
            console.log('[MultistepLogService] 开始处理日志ID:', zrfcLogid);

            // 检查 HeadLog 状态，只有 E 或 P 才能重推
            const headLog = await cds.run(
                SELECT.one.from(MultistepHeadLog).columns(['code']).where({ zrfc_logid: zrfcLogid })
            );

            if (!headLog) {
                return req.error(404, `未找到日志: ${zrfcLogid}`);
            }

            if (headLog.code !== 'E') {
                return req.error(400, `只有报错(E)状态的记录才能重推，当前状态: ${headLog.code}`);
            }
            //调用重推功能
            await retryHandler.retry(zrfcLogid);
            console.log('[MultistepLogService] 日志ID', zrfcLogid, '重推成功');
            return SELECT.one(MultistepHeadLog).where(targetKey);

        } catch (error) {
            console.error('[MultistepLogService] 日志ID', zrfcLogid, '处理失败:', error.message);
            return req.error(500, error.message);
        }
    });

    // 在头表 MultistepHeadLog 上注册关闭 action（仅报错状态可关闭）
    srv.on('closeStep', MultistepHeadLog, async (req) => {
        const targetKey = req.params[0];
        if (!targetKey) return req.error(400, '请选择数据');

        const zrfcLogid = targetKey.zrfc_logid;

        console.log('[MultistepLogService] 收到关闭请求 - zrfcLogid:', zrfcLogid);

        try {
            const headLog = await cds.run(
                SELECT.one.from(MultistepHeadLog).columns(['code']).where({ zrfc_logid: zrfcLogid })
            );

            if (!headLog) {
                return req.error(404, `未找到日志: ${zrfcLogid}`);
            }

            if (headLog.code !== 'E') {
                return req.error(400, `只有报错状态(E)的记录才能关闭，当前状态: ${headLog.code}`);
            }

            // 格式化当前时间（UTC+8 东八区）
            const now = new Date();
            const utc8 = new Date(now.getTime() + 8 * 60 * 60 * 1000);
            const pad = (n) => String(n).padStart(2, '0');
            const timeStr = `${utc8.getFullYear()}-${pad(utc8.getMonth() + 1)}-${pad(utc8.getDate())} ${pad(utc8.getHours())}:${pad(utc8.getMinutes())}:${pad(utc8.getSeconds())}`;

            // 获取当前登录用户（XSUAA 鉴权，未登录时为 anonymous）
            const attr = req.user?.attr || {};
            const userName = attr.name
                || attr.display_name
                || [attr.given_name, attr.family_name].filter(Boolean).join(' ')
                || attr.email
                || attr.user_name
                || (req.user?.id && req.user.id !== 'anonymous' ? req.user.id : '');

            const dbHeadLog = cds.entities['com.sap.zictm.MultistepHeadLog'];
            await cds.run(
                UPDATE(dbHeadLog)
                    .set({
                        code: 'C',
                        message: userName ? `在${timeStr}由${userName}关闭` : `在${timeStr}关闭`,
                        lastExecutionAt: now
                    })
                    .where({ zrfc_logid: zrfcLogid })
            );

            console.log('[MultistepLogService] 日志ID', zrfcLogid, '已关闭');
            return SELECT.one(MultistepHeadLog).where(targetKey);

        } catch (error) {
            console.error('[MultistepLogService] 日志ID', zrfcLogid, '关闭失败:', error.message);
            return req.error(500, error.message);
        }
    });
};
