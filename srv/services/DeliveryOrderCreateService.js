const cds = require('@sap/cds');
const CommonUtils = require('../handlers/CommonUtils');

class DeliveryOrderCreateService {
    constructor() {
        this.zrfcLogid = null;
        this.commonUtils = new CommonUtils();
    }

    async initService(zrfcLogid, zrfcid, canum) {
        this.zrfcLogid = zrfcLogid;
        this.zrfcid = zrfcid;
        this.canum = canum;
    }

    async execute(inputData) {
        try {
            const { zrfcid, canum, readsteps, zrfcLogid } = inputData;
            
            this.zrfcLogid = zrfcLogid;

            // 读取 ProcessConfig 表获取业务表名（使用业务表1）
            const businessTable = await this.commonUtils.getBusinessTableName(zrfcid, true);
            if (!businessTable) {
                const returnResult = {
                    code: 'E',
                    message: `未找到业务流程配置: ${zrfcid}`,
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }

            // 读取业务表数据（使用 zrfc_logid 查询）
            const businessDataList = await this.commonUtils.getBusinessData(businessTable, zrfcLogid, 'zrfc_logid');
            if (!businessDataList || businessDataList.length === 0) {
                const returnResult = {
                    code: 'E',
                    message: `未找到业务数据`,
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }

            // 全部行项目均为服务类物料（保费/运费）时不调用创建 API，直接跳过整个步骤
            const allServiceMaterial = businessDataList.every(item => this.commonUtils.isServiceMaterial(item));
            if (allServiceMaterial) {
                const returnResult = {
                    code: 'S',
                    message: '所有行项目均为服务类物料（保费/运费），跳过交货单创建',
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }

            let sourceDocument;
            let salesOrderType;
            let mainRowDataListForDelivery = businessDataList;

            // 如果是 SD07 或 SD10，需要根据业务表的 DeliveryDocument 和 DeliveryDocumentItem
            // 查询 PIDeliveryRel 获取 PIOrder 和 PIOrderItem，再查询 PISalesOrderRel 获取 SalesOrder
            if (zrfcid === 'SD07' || zrfcid === 'SD10') {
                console.log('[DeliveryOrderCreateService] SD07/SD10 业务数据条数:', businessDataList.length);
                businessDataList.forEach((item, idx) => {
                    console.log(`[DeliveryOrderCreateService] 业务数据[${idx}] ParentItem: '${item.ParentItem}', DeliveryDocument: ${item.DeliveryDocument}, DeliveryDocumentItem: ${item.DeliveryDocumentItem}`);
                });

                // 过滤出 ParentItem 为空或 '000000' 的业务数据（只创建主行，批次拆分行由 DeliveryOrderBatchSplitService 处理）
                // 同时跳过服务类物料（保费/运费）行，不参与关系表查询与交货单行构建
                const mainRowDataList = businessDataList.filter(item =>
                    (!item.ParentItem || item.ParentItem.trim() === '' || item.ParentItem === '000000')
                    && !this.commonUtils.isServiceMaterial(item)
                );
                console.log('[DeliveryOrderCreateService] 过滤后主行数据条数:', mainRowDataList.length);
                mainRowDataListForDelivery = mainRowDataList;

                const PIDeliveryRel = cds.entities['com.sap.zictm.PIDeliveryRel'];
                const PISalesOrderRel = cds.entities['com.sap.zictm.PISalesOrderRel'];

                // 收集主行的 DeliveryDocument + DeliveryDocumentItem 组合（去重）
                const deliveryPairs = [];
                const seenPairKeys = new Set();
                mainRowDataList.forEach(item => {
                    if (item.DeliveryDocument && item.DeliveryDocumentItem) {
                        const pairKey = `${item.DeliveryDocument}-${item.DeliveryDocumentItem}`;
                        if (!seenPairKeys.has(pairKey)) {
                            seenPairKeys.add(pairKey);
                            deliveryPairs.push({
                                DeliveryDocument: item.DeliveryDocument,
                                DeliveryDocumentItem: item.DeliveryDocumentItem
                            });
                        }
                    }
                });

                if (deliveryPairs.length > 0) {
                    // 批量查询 PIDeliveryRel（先按单号 IN 查出，再按 单号+行号 组合精确过滤）
                    const deliveryDocuments = [...new Set(deliveryPairs.map(p => p.DeliveryDocument))];
                    const pairKeySet = new Set(deliveryPairs.map(p => `${p.DeliveryDocument}-${p.DeliveryDocumentItem}`));
                    const relDataAll = await cds.run(
                        SELECT.from(PIDeliveryRel).where({
                            zrfc_logid: zrfcLogid,
                            DeliveryDocument: { in: deliveryDocuments }
                        })
                    );
                    // 按 DeliveryDocument + DeliveryDocumentItem 组合精确匹配
                    const deliveryRelDataList = relDataAll.filter(r =>
                        pairKeySet.has(`${r.DeliveryDocument}-${r.DeliveryDocumentItem}`)
                    );

                    console.log('[DeliveryOrderCreateService] SD07/SD10 获取 PIDeliveryRel 数据:', JSON.stringify(deliveryRelDataList));

                    if (deliveryRelDataList.length > 0) {
                        // 构建 DeliveryDocument+DeliveryDocumentItem -> {PIOrder, PIOrderItem} 的映射
                        const deliveryToPiMap = new Map();
                        deliveryRelDataList.forEach(item => {
                            if (item.DeliveryDocument) {
                                deliveryToPiMap.set(`${item.DeliveryDocument}-${item.DeliveryDocumentItem}`, {
                                    PIOrder: item.PIOrder,
                                    PIOrderItem: item.PIOrderItem
                                });
                            }
                        });

                        // 使用 PIDeliveryRel 中的 PIOrder/PIOrderItem 更新 mainRowDataList
                        mainRowDataList.forEach(item => {
                            const piInfo = deliveryToPiMap.get(`${item.DeliveryDocument}-${item.DeliveryDocumentItem}`);
                            if (piInfo) {
                                item.PIOrder = piInfo.PIOrder;
                                item.PIOrderItem = piInfo.PIOrderItem;
                            }
                        });

                        // 收集 PIOrder 和 PIOrderItem
                        const piOrders = deliveryRelDataList.map(item => item.PIOrder).filter(v => v);
                        const piOrderItems = deliveryRelDataList.map(item => item.PIOrderItem).filter(v => v);

                        // 批量查询 PISalesOrderRel
                        const salesOrderRels = await cds.run(
                            SELECT.from(PISalesOrderRel).where({
                                PIOrder: { in: piOrders },
                                PIOrderItem: { in: piOrderItems }
                            })
                        );

                        console.log('[DeliveryOrderCreateService] SD07/SD10 获取 PISalesOrderRel 数据:', JSON.stringify(salesOrderRels));

                        // 构建 PI -> PISalesOrderRel 的映射
                        const piToRelMap = new Map();
                        salesOrderRels.forEach(rel => {
                            if (rel.PIOrder && rel.PIOrderItem) {
                                const key = `${rel.PIOrder}-${rel.PIOrderItem}`;
                                piToRelMap.set(key, rel);
                            }
                        });

                        // 根据 zrfcid 将对应字段设置到 mainRowDataList 中
                        // SD07 设置 SalesOrder + SalesOrderItem，SD10 设置 PurchaseOrder1 + PurchaseOrderItem1
                        mainRowDataList.forEach(item => {
                            const piKey = `${item.PIOrder}-${item.PIOrderItem}`;
                            if (piToRelMap.has(piKey)) {
                                const rel = piToRelMap.get(piKey);
                                if (zrfcid === 'SD07') {
                                    item.SalesOrder = rel.SalesOrder;
                                    item.SalesOrderItem = rel.SalesOrderItem;
                                } else if (zrfcid === 'SD10') {
                                    item.PurchaseOrder1 = rel.PurchaseOrder1;
                                    item.PurchaseOrderItem1 = rel.PurchaseOrderItem1;
                                }
                            }
                        });

                        // 根据 zrfcid 确定 sourceDocument
                        // SD07 使用 SalesOrder，SD10 使用 PurchaseOrder1
                        if (salesOrderRels.length > 0) {
                            if (zrfcid === 'SD07') {
                                sourceDocument = salesOrderRels[0].SalesOrder;
                                console.log('[DeliveryOrderCreateService] SD07 获取 SalesOrder:', sourceDocument);
                            } else if (zrfcid === 'SD10') {
                                sourceDocument = salesOrderRels[0].PurchaseOrder1;
                                console.log('[DeliveryOrderCreateService] SD10 获取 PurchaseOrder1:', sourceDocument);
                            }
                        }

                        // 通过 PIOrder/PIOrderItem 查询 SalesOrderCreate 表获取 SalesOrderType
                        if (piOrders.length > 0 && piOrderItems.length > 0) {
                            const SalesOrderCreate = cds.entities['com.sap.zictm.SalesOrderCreate'];
                            const salesOrderCreates = await cds.run(
                                SELECT.from(SalesOrderCreate).where({
                                    PIOrder: { in: piOrders },
                                    PIOrderItem: { in: piOrderItems }
                                })
                            );

                            console.log('[DeliveryOrderCreateService] SD07/SD10 获取 SalesOrderCreate 数据:', JSON.stringify(salesOrderCreates));

                            // SD07/SD10 直接从查询结果获取 SalesOrderType
                            if (salesOrderCreates.length > 0 && salesOrderCreates[0].SalesOrderType) {
                                salesOrderType = salesOrderCreates[0].SalesOrderType;
                                console.log('[DeliveryOrderCreateService] SD07/SD10 获取 SalesOrderType:', salesOrderType);
                            }
                        }
                    }
                }
            } else {
                // 使用通用工具类读取之前步骤的 objkey（销售订单号）
                sourceDocument = await this.commonUtils.getPreviousStepObjkey(zrfcLogid, zrfcid, readsteps, canum);
                // 获取销售订单类型（从第一条业务数据获取）
                salesOrderType = businessDataList[0]?.SalesOrderType;
            }

            // 借贷项订单（CR/DR）不需要生成交货单，直接跳过
            if (salesOrderType === 'CR' || salesOrderType === 'DR') {
                console.log(`销售订单类型 ${salesOrderType} 为借贷项订单，步骤跳过`);
                const returnResult = {
                    code: 'S',
                    message: `销售订单类型 ${salesOrderType} 为借贷项订单，跳过交货单创建`,
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }

            // SD02 退货订单（CBRE）不需要生成交货单，直接跳过
            if (zrfcid === 'SD02' && salesOrderType === 'CBRE') {
                console.log('[DeliveryOrderCreateService] SD02 销售订单类型 CBRE，步骤跳过');
                const returnResult = {
                    code: 'S',
                    message: 'SD02 销售订单类型 CBRE，跳过交货单创建',
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }
            
            // 根据 zrfcid、canum 和销售订单类型确定 API 配置
            let csrfUrl, createUrl;
            if (((zrfcid === 'SD04' && canum === 150) || (zrfcid === 'SD07' && canum === 50) || (zrfcid === 'SD11')) && salesOrderType === 'CBRE') {
                // 使用退货交货单 API
                csrfUrl = '/sap/opu/odata/sap/API_CUSTOMER_RETURNS_DELIVERY_SRV;v=2/A_ReturnsDeliveryHeader';
                createUrl = '/sap/opu/odata/sap/API_CUSTOMER_RETURNS_DELIVERY_SRV;v=2/A_ReturnsDeliveryHeader';
            } else {
                // 使用外向交货单 API
                csrfUrl = '/sap/opu/odata/sap/API_OUTBOUND_DELIVERY_SRV;v=0002/';
                createUrl = '/sap/opu/odata/sap/API_OUTBOUND_DELIVERY_SRV;v=0002/A_OutbDeliveryHeader';
            }

            // 获取 CSRF token
            const csrfResult = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: csrfUrl,
                    headers: {
                        'X-CSRF-Token': 'Fetch'
                    }
                }
            );

            // 提取 cookie 和 CSRF token
            const cookies = csrfResult.headers['set-cookie'] || [];
            const cookieString = cookies.map(cookie => cookie.split(';')[0]).join('; ');
            const csrfToken = csrfResult.headers['x-csrf-token'];

            // 构建交货单创建数据（传入主行数据，一次性创建一张交货单）
            const deliveryOrderData = await this.buildDeliveryOrderData(mainRowDataListForDelivery, zrfcid, canum, sourceDocument, businessDataList);
            
            console.log('交货单数据:', JSON.stringify(deliveryOrderData, null, 2));

            // 调用交货单创建 API（一次性创建一张交货单，含所有行项目）
            const result = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'POST',
                    url: createUrl,
                    data: deliveryOrderData,
                    headers: {
                        'X-CSRF-Token': csrfToken,
                        'Accept': 'application/json',
                        'Cookie': cookieString,
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true;
                    }
                }
            );

            console.log('创建交货单状态码:', result.status);

            if (result.status >= 200 && result.status < 300) {
                const responseData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
                const deliveryDocument = responseData?.d?.DeliveryDocument || '';

                console.log('交货单创建成功:', deliveryDocument);

                switch (zrfcid) {
                    case 'SD07':
                    case 'SD10':
                        // 批量更新 PIDeliveryRel（使用原始业务数据，包括批次拆分行）
                        await this.updatePIDeliveryRel(deliveryDocument, businessDataList, salesOrderType);
                        break;
                    case 'SD02':
                    case 'SD04':
                    case 'SD11':
                        // 更新 SDDocRel 表的交货单号/行号（SD02 固定对外，SD04 按 canum 区分公司间/对外）
                        await this.updateSDDocRel(deliveryDocument, businessDataList, canum, zrfcid);
                        break;
                }

                const returnResult = {
                    code: 'S',
                    message: '交货单创建成功',
                    objkey: deliveryDocument
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            } else {
                const errorMessage = this.parseError(result.data);
                console.error('交货单创建失败:', errorMessage);
                const returnResult = {
                    code: 'E',
                    message: errorMessage,
                    objkey: ''
                };
                console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
                return returnResult;
            }

        } catch (error) {
            console.error('DeliveryOrderCreateService 执行失败:', error);
            const returnResult = {
                code: 'E',
                message: error.message || '交货单创建失败',
                objkey: ''
            };
            console.log('[DeliveryOrderCreateService] 返回结果:', JSON.stringify(returnResult));
            return returnResult;
        }
    }

    /**
     * 构建交货单创建数据
     * @param {Array} businessDataList - 业务数据列表（SD07/SD10 为主行）
     * @param {string} zrfcid - 业务流程ID
     * @param {number|string} canum - 步骤序号
     * @param {string} sourceDocument - 上一步的 objkey（销售订单号）
     * @param {Array} allBusinessDataList - 原始业务数据（含批次拆分行），用于计算主行交货数量
     * @returns {Object} 交货单创建数据
     */
    async buildDeliveryOrderData(businessDataList, zrfcid, canum, sourceDocument, allBusinessDataList = businessDataList) {
        const { SELECT } = cds.ql;

        // 批量预查 SDDocRel，构建 SalesOrder+SalesOrderItem -> 记录 的映射（仅 SD02/SD04/SD11 使用）
        const sdDocRelMap = new Map();
        const needSdDocRel = zrfcid === 'SD02' || zrfcid === 'SD04' || zrfcid === 'SD11';
        if (needSdDocRel) {
            const SDDocRel = cds.entities['com.sap.zictm.SDDocRel'];
            const salesOrders = [...new Set(businessDataList.map(i => i.SalesOrder).filter(v => v))];
            const salesOrderItems = [...new Set(businessDataList.map(i => i.SalesOrderItem).filter(v => v))];
            if (salesOrders.length > 0 && salesOrderItems.length > 0) {
                const relRows = await cds.run(
                    SELECT.from(SDDocRel).where({
                        zrfc_logid: this.zrfcLogid,
                        SalesOrder: { in: salesOrders },
                        SalesOrderItem: { in: salesOrderItems }
                    })
                );
                (relRows || []).forEach(r => {
                    sdDocRelMap.set(`${r.SalesOrder}-${r.SalesOrderItem}`, r);
                });
            }
            console.log(`[DeliveryOrderCreateService] SDDocRel 预查询完成, 命中: ${sdDocRelMap.size} 条`);
        }

        // 构建行项目
        const deliveryItems = [];
        let skippedCount = 0;
        for (const item of businessDataList) {
            // 服务类物料（保费 50199998/运费 50199999）不产生交货单行项目
            if (this.commonUtils.isServiceMaterial(item)) {
                console.log(`[DeliveryOrderCreateService] 跳过服务类物料行: DeliveryDocumentItem=${item.DeliveryDocumentItem}, SalesOrderItem=${item.SalesOrderItem}`);
                continue;
            }

            let referenceItem;
            if ((zrfcid === 'SD04' && canum === 60) || (zrfcid === 'SD11' && canum === 70)) {
                // SDDocRel：公司间采购订单行号
                const relRow = sdDocRelMap.get(`${item.SalesOrder}-${item.SalesOrderItem}`);
                referenceItem = relRow?.InterCompanyPurchaseOrderItem;
            } else if (zrfcid === 'SD02' || (zrfcid === 'SD04' && canum === 150)) {
                // SDDocRel：对外销售订单行号
                const relRow = sdDocRelMap.get(`${item.SalesOrder}-${item.SalesOrderItem}`);
                referenceItem = relRow?.ExternalSalesOrderItem;
            } else if (zrfcid === 'SD07') {
                referenceItem = item.SalesOrderItem;
            } else if (zrfcid === 'SD10') {
                referenceItem = item.PurchaseOrderItem1;    
            } else {
                referenceItem = item.PIOrderItem;
            }
            
            // (STO) 使用 5 位数，其他情况使用 6 位数
            const digitCount = (zrfcid === 'SD04' && canum === 60) || (zrfcid === 'SD11' && canum === 70) ? 5 : 6;
            const referenceDocumentItem = this.padLeft(referenceItem, digitCount, '0');

            // 参考行号为空不能提交（SAP 会报"数据不一致/凭证不存在"）
            if (!referenceDocumentItem) {
                console.warn(`[DeliveryOrderCreateService] 行项目缺少参考行号，跳过: Material=${item.Material || item.Product}, PIOrder=${item.PIOrder}, PIOrderItem=${item.PIOrderItem}, SalesOrderItem=${item.SalesOrderItem}, PurchaseOrderItem1=${item.PurchaseOrderItem1}, DeliveryDocumentItem=${item.DeliveryDocumentItem}`);
                skippedCount++;
                continue;
            }

            const deliveryItem = {
                ReferenceSDDocument: sourceDocument,
                ReferenceSDDocumentItem: referenceDocumentItem
            };

            // SD07/SD10 业务表为 DeliveryActualInfo，交货数量取 ActualDeliveryQuantity：
            // 有批次拆分行时取同物料拆分行数量之和，无拆分行时取主行数量（与 DeliveryOrderItemUpdateService 主行更新口径一致）
            if (zrfcid === 'SD07' || zrfcid === 'SD10') {
                const mainMaterial = this.normalizeMaterial(item.Material || item.Product);
                const splitRows = allBusinessDataList.filter(row =>
                    row.ParentItem && row.ParentItem.trim() !== '' && row.ParentItem !== '000000' &&
                    this.normalizeMaterial(row.Material || row.Product) === mainMaterial
                );

                const deliveryQuantity = splitRows.length > 0
                    ? splitRows.reduce((sum, row) => sum + (Number(row.ActualDeliveryQuantity) || 0), 0)
                    : Number(item.ActualDeliveryQuantity) || 0;

                if (deliveryQuantity > 0) {
                    deliveryItem.ActualDeliveryQuantity = String(deliveryQuantity);
                    deliveryItem.DeliveryQuantityUnit = item.DeliveryQuantityUnit || '';
                }
            }

            deliveryItems.push(deliveryItem);
        }

        console.log(`[DeliveryOrderCreateService] 构建交货单行项目: ${deliveryItems.length} 条, 跳过: ${skippedCount} 条, 参考单据: ${sourceDocument}`);

        if (deliveryItems.length === 0) {
            throw new Error('未构建出任何交货单行项目，请检查业务数据与关系表（PISalesOrderRel/SDDocRel）是否已正确写入');
        }

        // 构建基本数据
        const deliveryOrderData = {
            to_DeliveryDocumentItem: {
                results: deliveryItems
            }
        };

        return deliveryOrderData;
    }

    /**
     * 将交货单号批量更新到 PIDeliveryRel 表（SD07/SD10 使用）
     * 只更新 ParentItem 为空的行（批次拆分前的主行）
     * @param {string} deliveryDocument - 创建的交货单号
     * @param {Array} businessDataList - 业务数据列表
     * @param {string} salesOrderType - 销售订单类型
     */
    async updatePIDeliveryRel(deliveryDocument, businessDataList, salesOrderType) {
        try {
            const PIDeliveryRel = cds.entities['com.sap.zictm.PIDeliveryRel'];
            const { UPDATE, SELECT } = cds.ql;

            const businessDeliveryDocuments = businessDataList.map(b => b.DeliveryDocument || '').filter(v => v);
            const businessDeliveryItems = businessDataList.map(b => b.DeliveryDocumentItem || '').filter(v => v);

            if (businessDeliveryDocuments.length === 0 || businessDeliveryItems.length === 0) {
                console.warn('[updatePIDeliveryRel] 业务数据为空，跳过更新');
                return;
            }

            console.log(`[updatePIDeliveryRel] 开始批量更新 PIDeliveryRel, deliveryDocument=${deliveryDocument}, businessDataList.length=${businessDataList.length}`);

            // 批量查询 PIDeliveryRel 记录
            const existingRecords = await cds.run(
                SELECT.from(PIDeliveryRel)
                    .where({
                        DeliveryDocument: { in: businessDeliveryDocuments },
                        DeliveryDocumentItem: { in: businessDeliveryItems }
                    })
            );

            console.log(`[updatePIDeliveryRel] 查询到 ${existingRecords.length} 条 PIDeliveryRel 记录`);

            // 按 DeliveryDocument+DeliveryDocumentItem 建立映射
            const existingMap = new Map();
            existingRecords.forEach(record => {
                const key = `${record.DeliveryDocument}-${record.DeliveryDocumentItem}`;
                existingMap.set(key, record);
            });

            // 构建批量更新的 SET 数据列表
            const updateTasks = [];
            for (let i = 0; i < businessDataList.length; i++) {
                const businessData = businessDataList[i];

                // 服务类物料（保费/运费）无交货单行项目，不回写关系表
                if (this.commonUtils.isServiceMaterial(businessData)) {
                    console.log(`[updatePIDeliveryRel] 跳过服务类物料行: DeliveryDocumentItem=${businessData.DeliveryDocumentItem}`);
                    continue;
                }

                const businessDeliveryItem = businessData.DeliveryDocumentItem || '000010';
                const key = `${businessData.DeliveryDocument}-${businessDeliveryItem}`;
                const existingRecord = existingMap.get(key);

                if (!existingRecord) {
                    console.warn(`[updatePIDeliveryRel] 未找到匹配的 PIDeliveryRel 记录: ${key}`);
                    continue;
                }

                const setData = { DeliveryNo1: deliveryDocument, DeliveryNoItem1: businessDeliveryItem };
                if (salesOrderType) {
                    setData.SalesOrderType = salesOrderType;
                }

                updateTasks.push({
                    where: {
                        PIOrder: existingRecord.PIOrder,
                        PIOrderItem: existingRecord.PIOrderItem,
                        DeliveryDocument: existingRecord.DeliveryDocument,
                        DeliveryDocumentItem: existingRecord.DeliveryDocumentItem
                    },
                    setData
                });
            }

            // 批量执行更新（顺序）
            let updatedCount = 0;
            for (const task of updateTasks) {
                const result = await cds.run(UPDATE(PIDeliveryRel).set(task.setData).where(task.where));
                console.log(`[updatePIDeliveryRel] 更新 PIDeliveryRel: PIOrder=${task.where.PIOrder}, PIOrderItem=${task.where.PIOrderItem}, DeliveryNo1=${task.setData.DeliveryNo1}, 结果=${result}`);
                updatedCount++;
            }

            console.log(`[updatePIDeliveryRel] 批量更新完成，共更新 ${updatedCount} 条`);
        } catch (error) {
            console.error(`[updatePIDeliveryRel] PIDeliveryRel 批量更新失败:`, error);
        }
    }

    /**
     * SD04：更新数帝单据关系表 SDDocRel 的交货单号/行号（无记录则新增）
     * - canum 60:  InterCompanyOutboundDelivery / InterCompanyOutboundDeliveryItem（公司间外向交货单）
     * - canum 150: ExternalOutboundDelivery / ExternalOutboundDeliveryItem（对外外向交货单）
     * 以业务表（销售出库单）主键 SalesOrder + SalesOrderItem 为键，
     * 行号直接取业务表 SalesOrderItem（与 updatePIDeliveryRel 一致，不做 SAP 行项目匹配）
     */
    async updateSDDocRel(deliveryDocument, businessDataList, canum, zrfcid) {
        try {
            const SDDocRel = cds.entities['com.sap.zictm.SDDocRel'];
            const { UPDATE, INSERT } = cds.ql;

            let updatedCount = 0;
            let insertedCount = 0;

            for (const item of businessDataList) {
                // 服务类物料（保费/运费）无交货单行项目，不回写关系表
                if (this.commonUtils.isServiceMaterial(item)) {
                    console.log(`[DeliveryOrderCreateService.updateSDDocRel] 跳过服务类物料行: SalesOrder=${item.SalesOrder}, SalesOrderItem=${item.SalesOrderItem}`);
                    continue;
                }

                const docSalesOrder = item.SalesOrder || '';
                const docSalesOrderItem = item.SalesOrderItem || '';

                if (!docSalesOrder || !docSalesOrderItem) {
                    console.warn('[DeliveryOrderCreateService.updateSDDocRel] 业务数据主键为空，跳过');
                    continue;
                }

                // 按 zrfcid/canum 决定写入的字段，行号直接用业务表 SalesOrderItem
                // 对外：SD02 / SD04 canum=150 / SD11 canum=30
                const isExternal = zrfcid === 'SD02'
                    || (zrfcid === 'SD04' && canum === 150)
                    || (zrfcid === 'SD11' && canum === 30);
                // 公司间：SD04 canum=60 / SD11 canum=120
                const isInterCompany = (zrfcid === 'SD04' && canum === 60)
                    || (zrfcid === 'SD11' && canum === 120);

                let setData;
                if (isExternal) {
                    setData = {
                        ExternalOutboundDelivery: deliveryDocument,
                        ExternalOutboundDeliveryItem: docSalesOrderItem
                    };
                } else if (isInterCompany) {
                    setData = {
                        InterCompanyOutboundDelivery: deliveryDocument,
                        InterCompanyOutboundDeliveryItem: docSalesOrderItem
                    };
                } else {
                    console.warn(`[DeliveryOrderCreateService.updateSDDocRel] 未处理的 zrfcid/canum: ${zrfcid}/${canum}，跳过`);
                    continue;
                }

                // 先尝试更新
                const updateResult = await cds.run(
                    UPDATE(SDDocRel).set(setData).where({ SalesOrder: docSalesOrder, SalesOrderItem: docSalesOrderItem })
                );

                if (updateResult?.affectedRows === 0 || !updateResult) {
                    // 无记录则插入
                    await cds.run(
                        INSERT.into(SDDocRel).entries({
                            SalesOrder: docSalesOrder,
                            SalesOrderItem: docSalesOrderItem,
                            ...setData,
                            zrfcid: zrfcid,
                            zrfc_logid: this.zrfcLogid
                        })
                    );
                    insertedCount++;
                } else {
                    updatedCount++;
                }
            }

            console.log(`[DeliveryOrderCreateService.updateSDDocRel] 更新完成, 更新: ${updatedCount} 条, 插入: ${insertedCount} 条`);
        } catch (error) {
            console.error('[DeliveryOrderCreateService.updateSDDocRel] 更新 SDDocRel 失败:', error);
        }
    }

    /**
     * 物料号归一化：去首尾空格、去前导零
     * @param {string} material - 物料号
     * @returns {string} 归一化后的物料号
     */
    normalizeMaterial(material) {
        return String(material || '').trim().replace(/^0+/, '');
    }

    /**
     * 左补齐字符串
     * @param {string|number} str - 待补齐的字符串或数字
     * @param {number} length - 目标长度
     * @param {string} padStr - 补齐字符
     * @returns {string} 补齐后的字符串
     */
    padLeft(str, length, padStr) {
        if (!str) return '';
        return String(str).padStart(length, padStr);
    }

    /**
     * 解析错误信息
     * @param {Object|string} errorData - 错误数据
     * @returns {string} 错误信息
     */
    parseError(errorData) {
        if (!errorData) return '未知错误';

        if (typeof errorData === 'string') {
            try {
                errorData = JSON.parse(errorData);
            } catch (e) {
                return errorData;
            }
        }

        const messages = [];
        // 取主错误消息
        if (errorData?.error?.message?.value) {
            messages.push(errorData.error.message.value);
        } else if (errorData?.error?.message) {
            messages.push(errorData.error.message);
        } else if (errorData?.message) {
            messages.push(errorData.message);
        }
        // 取 errordetails 中的消息
        if (errorData?.error?.innererror?.errordetails && errorData.error.innererror.errordetails.length > 0) {
            const detailMessages = errorData.error.innererror.errordetails.map(d => d.message).filter(m => m);
            if (detailMessages.length > 0) {
                messages.push(...detailMessages);
            }
        }
        // 拼接所有消息
        if (messages.length > 0) {
            return messages.join('; ');
        } else {
            return JSON.stringify(errorData);
        }
    }
}

module.exports = DeliveryOrderCreateService;