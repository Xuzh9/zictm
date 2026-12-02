const cds = require('@sap/cds');
const { SELECT } = cds.ql;
const CommonUtils = require('../handlers/CommonUtils');

class SalesOrderPricingUpdateService {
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
            const { zrfcid, canum, serviceName, readsteps, objkey, zrfcLogid, zdfjy } = inputData;
            
            this.zrfcLogid = zrfcLogid;

            // 读取 ProcessConfig 表获取业务表名（使用业务表1）
            const businessTable = await this.commonUtils.getBusinessTableName(zrfcid, true);
            if (!businessTable) {
                return {
                    code: 'E',
                    message: `未找到业务流程配置: ${zrfcid}`,
                    objkey: ''
                };
            }

            // 读取业务表数据（使用 zrfc_logid 查询）
            const businessDataList = await this.commonUtils.getBusinessData(businessTable, zrfcLogid, 'zrfc_logid');
            if (!businessDataList || businessDataList.length === 0) {
                return {
                    code: 'E',
                    message: `未找到业务数据，销售订单号: ${salesOrder}`,
                    objkey: ''
                };
            }

            // 借贷项订单（CR/DR）没有可更新的定价，直接跳过
            const salesOrderType = businessDataList[0]?.SalesOrderType;
            if (salesOrderType === 'CR' || salesOrderType === 'DR') {
                console.log(`[SalesOrderPricingUpdateService] 销售订单类型 ${salesOrderType} 为借贷项订单，步骤跳过`);
                return {
                    code: 'S',
                    message: `销售订单类型 ${salesOrderType} 为借贷项订单，跳过定价更新`,
                    objkey: ''
                };
            }

            // 使用通用工具类读取之前步骤的 objkey（销售订单号）
            let salesOrderNumber = objkey;
            const previousObjkey = await this.commonUtils.getPreviousStepObjkey(zrfcLogid, zrfcid, readsteps, canum);
            if (previousObjkey) {
                salesOrderNumber = previousObjkey;
            }

            // objkey 为空时跳过步骤
            if (!salesOrderNumber) {
                console.log('[SalesOrderPricingUpdateService] objkey 为空，跳过定价更新');
                return {
                    code: 'S',
                    message: 'objkey 为空，跳过定价更新',
                    objkey: ''
                };
            }

            // 根据 zdfjy 和 canum 查找 MPTStepConfig 配置
            const mptStepConfig = await this.commonUtils.getMPTStepConfig(zdfjy, canum);

            // 根据 zrfcid 获取销售订单行项目数据
            let piSalesOrderRelRecords = [];
            let salesOrderItems = [];
            if (zrfcid === 'SD01' || zrfcid === 'SD03' || zrfcid === 'SD06' || zrfcid === 'SD08' || zrfcid === 'SD12' || zrfcid === 'SD13') {
                // 查询 PISalesOrderRel 表获取销售订单号和行号
                piSalesOrderRelRecords = await this.getPISalesOrderRelRecords(businessDataList);
                // 注意：运保费行（服务物料）不会生成销售订单号，
                // 行级跳过逻辑在 buildItemMappingFromRecords 中处理，不在此处整步跳过
            } else if (zrfcid === 'SD04' || zrfcid === 'SD11') {
                // SD04/SD11：查询 SDDocRel 获取公司间采购订单行号，并按上一步销售订单号获取 SAP 行项目
                piSalesOrderRelRecords = await this.getSDDocRelRecords(businessDataList);
                salesOrderItems = await this.getSalesOrderItemsFromAPI(salesOrderNumber);
            }

            // 从查询结果中获取行项目号映射
            const itemMapping = this.buildItemMappingFromRecords(businessDataList, piSalesOrderRelRecords, zrfcid, canum, salesOrderNumber, salesOrderItems);

            // 无有效映射：要么全部是服务类物料（保费/运费），要么未匹配到 SAP 行项目
            if (!itemMapping || itemMapping.length === 0) {
                console.log(`[SalesOrderPricingUpdateService] 行项目映射为空（业务数据 ${businessDataList.length} 条），跳过定价更新`);
                return {
                    code: 'S',
                    message: '行项目映射为空（可能均为服务类物料，或未匹配到 SAP 行项目），跳过定价更新',
                    objkey: salesOrderNumber
                };
            }

            // 根据 zrfcid 和 canum 确定需要更新的定价类型
            const pricingTypes = this.getPricingTypes(zrfcid, canum);
            console.log(`需要更新的定价类型: ${JSON.stringify(pricingTypes)}`);

            // 循环处理每个行项目
            const updateResults = [];
            let csrfToken = null;
            let cookieString = null;
            
            for (let i = 0; i < itemMapping.length; i++) {
                const mapping = itemMapping[i];
                const { salesOrder: mappingSalesOrder, salesOrderItem, businessData } = mapping;

                console.log(`处理销售订单 ${mappingSalesOrder} 行项目 ${salesOrderItem}`);
                
                // 处理每种定价类型
                for (const pricingType of pricingTypes) {
                    const { conditionType, valueField, currencyField, quantityField } = pricingType;
                    // 取值：PMP0 时 calcPrice（计算单价）有值则优先使用，否则用 PurchasePrice
                    let fieldValue = businessData[valueField];
                    if (valueField === 'PurchasePrice') {
                        const calcPrice = parseFloat(businessData.calcPrice);
                        if (!isNaN(calcPrice) && calcPrice !== 0) {
                            fieldValue = calcPrice;
                        }
                    }
                    
                    // 如果字段值为空或0，则跳过该定价类型
                    if (!fieldValue || fieldValue === 0) {
                        console.log(`字段 ${valueField} 为空或0，跳过定价类型 ${conditionType}`);
                        continue;
                    }

                    // GET 获取该行项目的指定定价元素
                    const itemPricingUrl = `/sap/opu/odata/sap/API_SALES_ORDER_SRV/A_SalesOrderItem(SalesOrder='${mappingSalesOrder}',SalesOrderItem='${salesOrderItem}')/to_PricingElement?$filter=ConditionType eq '${conditionType}'`;
                    console.log('查询定价元素 URL:', itemPricingUrl);
                    
                    const pricingResult = await this.commonUtils.executeHttpRequestWithRetry(
                        {
                            destinationName: this.commonUtils.getDestinationName()
                        },
                        {
                            method: 'GET',
                            url: itemPricingUrl,
                            headers: {
                                'X-CSRF-Token': csrfToken ? csrfToken : 'Fetch',
                                'Cookie': cookieString,
                                'sap-language': 'ZH'
                            },
                            validateStatus: function (status) {
                                return true;
                            }
                        }
                    );
                    
                    // 如果是第一个请求，提取 CSRF token 和 cookie
                    if (i === 0 && pricingTypes.indexOf(pricingType) === 0) {
                        const cookies = pricingResult.headers['set-cookie'] || [];
                        cookieString = cookies.map(cookie => cookie.split(';')[0]).join('; ');
                        csrfToken = pricingResult.headers['x-csrf-token'];
                    }
                    
                    if (pricingResult.status < 200 || pricingResult.status >= 300) {
                        console.error(`获取行项目 ${salesOrderItem} 定价元素 ${conditionType} 失败，状态码: ${pricingResult.status}`);
                        updateResults.push({
                            salesOrderItem: salesOrderItem,
                            conditionType: conditionType,
                            status: pricingResult.status,
                            success: false,
                            error: true,
                            message: `获取定价元素 ${conditionType} 失败，状态码: ${pricingResult.status}`
                        });
                        continue;
                    }
                    
                    // 解析定价元素数据
                    const pricingData = typeof pricingResult.data === 'string' ? JSON.parse(pricingResult.data) : pricingResult.data;
                    const itemElements = pricingData?.d?.results || pricingData?.value || [];
                    
                    // 找到指定的定价类型
                    const element = itemElements[0];
                    
                    if (element) {
                        // PATCH 更新现有定价元素
                        const { PricingProcedureStep, PricingProcedureCounter } = element;
                        const updateUrl = `/sap/opu/odata/sap/API_SALES_ORDER_SRV/A_SalesOrderItemPrElement(SalesOrder='${mappingSalesOrder}',SalesOrderItem='${salesOrderItem}',PricingProcedureStep='${PricingProcedureStep}',PricingProcedureCounter='${PricingProcedureCounter}')`;
                        
                        console.log('更新定价元素 URL:', updateUrl);

                        // 根据定价类型构建更新数据
                        const updateData = {
                            ConditionRateValue: Number(fieldValue).toFixed(2)
                        };
                        
                        if (currencyField && businessData[currencyField]) {
                            updateData.ConditionCurrency = businessData[currencyField];
                        }
                        // 寄售/委外/退货寄售等行项目类别，ConditionCurrency 默认 CNY（与 PurchaseOrderCreateService 保持一致）
                        const itemTypeOrCategory = businessData.SalesOrderItemType || businessData.SalesOrderItemCategory || '';
                        if (['CBLN', 'CBXN', 'CRLN', 'CRXN', 'RBLN'].includes(itemTypeOrCategory)) {
                            updateData.ConditionCurrency = 'CNY';
                        }
                        if (quantityField && businessData[quantityField]) {
                            updateData.ConditionQuantity = businessData[quantityField];
                        }
                        // 价格单位：未指定 quantityField 时默认取业务表 NetPriceQuantity，为空则为 1
                        if (updateData.ConditionQuantity === undefined) {
                          //  updateData.ConditionQuantity = businessData.NetPriceQuantity || '1';
                           //   updateData.ConditionQuantity = String(businessData.NetPriceQuantity) || '1';
                           // add by zengcf 20261001
                           updateData.ConditionQuantity = businessData.NetPriceQuantity ? String(businessData.NetPriceQuantity) : '1';
                        }
                        // 价格单位单位：有值用业务表单位，没有则取物料主数据基本单位
                        const material = businessData.Material || businessData.Product || '';
                        const quantityUnit = businessData.RequestedQuantityUnit
                            || (await this.getMaterialBaseUnit(material))
                            || '';
                        if (quantityUnit) {
                            updateData.ConditionQuantityUnit = quantityUnit;
                        }
                        
                        console.log('更新数据:', JSON.stringify(updateData));

                        const result = await this.commonUtils.executeHttpRequestWithRetry(
                            {
                                destinationName: this.commonUtils.getDestinationName()
                            },
                            {
                                method: 'PATCH',
                                url: updateUrl,
                                data: updateData,
                                headers: {
                                    'X-CSRF-Token': csrfToken,
                                    'Content-Type': 'application/json;charset=UTF-8',
                                    'Cookie': cookieString,
                                    'sap-language': 'ZH',
                                    'If-Match': '*'
                                },
                                validateStatus: function (status) {
                                    return true;
                                }
                            }
                        );

                        // 解析SAP返回的错误信息
                        let errorMessage = '';
                        if (result.status >= 400 && result.data) {
                            // 处理JSON格式错误
                            if (result.data?.error) {
                                errorMessage = result.data.error.message?.value || result.data.error.message || JSON.stringify(result.data.error);
                            }
                            // 处理XML格式错误（SAP API可能返回XML）
                            else if (typeof result.data === 'string' && result.data.startsWith('<?xml')) {
                                const messageMatch = result.data.match(/<message[^>]*>([^<]+)<\/message>/);
                                errorMessage = messageMatch ? messageMatch[1] : 'XML格式错误';
                            }
                            else {
                                errorMessage = typeof result.data === 'string' ? result.data : JSON.stringify(result.data);
                            }
                        }
                        
                        // 打印详细错误信息
                        if (!(result.status >= 200 && result.status < 300)) {
                            console.error(`更新定价元素失败: 行项目 ${salesOrderItem}, 定价类型 ${conditionType}, 状态码: ${result.status}, 错误信息: ${errorMessage}`);
                        }
                        
                        updateResults.push({
                            salesOrderItem: salesOrderItem,
                            conditionType: conditionType,
                            status: result.status,
                            success: result.status >= 200 && result.status < 300,
                            error: result.status >= 400,
                            message: errorMessage
                        });
                    } else {
                        // 找不到定价元素：按失败处理，整步返回报错
                        console.error(`行项目 ${salesOrderItem} 未找到 ${conditionType} 定价元素`);
                        updateResults.push({
                            salesOrderItem: salesOrderItem,
                            conditionType: conditionType,
                            status: 0,
                            success: false,
                            message: `行项目 ${salesOrderItem} 未找到 ${conditionType} 定价元素`
                        });
                    }
                }
            }
            
            console.log('定价元素更新完成，结果:', JSON.stringify(updateResults, null, 2));

            // 获取第一个销售订单号用于返回
            const firstSalesOrder = itemMapping.length > 0 ? itemMapping[0].salesOrder : '';

            // 检查所有定价元素修改结果
            const hasError = updateResults.some(r => r.error);
            const allSuccess = updateResults.length > 0 && updateResults.every(r => r.success) && !hasError;
            const failedItems = updateResults.filter(r => !r.success);
            
            if (allSuccess) {
                console.log('所有销售订单定价元素修改成功:', firstSalesOrder);
                return {
                    code: 'S',
                    message: '销售订单定价修改成功',
                    objkey: firstSalesOrder
                };
            } else if (updateResults.length === 0) {
                console.log('所有定价类型都没有需要更新的字段，步骤跳过');
                return {
                    code: 'S',
                    message: '所有定价类型都没有需要更新的字段，步骤跳过',
                    objkey: firstSalesOrder
                };
            } else {
                const errorMessage = `定价元素修改失败: ${failedItems.map(i => i.message || `${i.salesOrderItem}-${i.conditionType}`).join(', ')}`;
                console.error(errorMessage);
                return {
                    code: 'E',
                    message: errorMessage,
                    objkey: ''
                };
            }

        } catch (error) {
            console.error('SalesOrderPricingUpdateService 执行失败:', error);
            return {
                code: 'E',
                message: error.message || '销售订单定价修改失败',
                objkey: ''
            };
        }
    }

    /**
     * 根据 zrfcid 和 canum 确定需要更新的定价类型
     * @param {string} zrfcid - 业务流程ID
     * @param {string} canum - 步骤号
     * @returns {Array} 定价类型配置列表
     */
    getPricingTypes(zrfcid, canum) {
        const step = parseInt(canum);
        
        // 更新 PMP0（取值优先 calcPrice 计算单价，否则用 PurchasePrice 采购单价）
        if (zrfcid === 'SD01' || zrfcid === 'SD04' || zrfcid === 'SD06' || zrfcid === 'SD08' || zrfcid === 'SD11' || zrfcid === 'SD12' || (zrfcid === 'SD03' && step === 50) || zrfcid === 'SD13') {
            return [{
                conditionType: 'PMP0',
                valueField: 'PurchasePrice',
                currencyField: 'TransactionCurrency',
                quantityField: null
            }];
        }
        
        // SD03 且步骤为 10：更新 ZB01、ZB02、ZB03、ZB04、ZC01、ZC02、ZP00
        if (zrfcid === 'SD03' && step === 10) {
            return [
                { conditionType: 'ZB01', valueField: 'ZB01_Value', currencyField: 'ZB01_CurrencyCode', quantityField: 'ZB01_UnitOfMeasure' },
                { conditionType: 'ZB02', valueField: 'ZB02_Value', currencyField: 'ZB02_CurrencyCode', quantityField: 'ZB02_UnitOfMeasure' },
                { conditionType: 'ZB03', valueField: 'ZB03_Value', currencyField: 'ZB03_CurrencyCode', quantityField: 'ZB03_UnitOfMeasure' },
                { conditionType: 'ZB04', valueField: 'ZB04_Value', currencyField: 'ZB04_CurrencyCode', quantityField: 'ZB04_UnitOfMeasure' },
                { conditionType: 'ZC01', valueField: 'ZC01_Value', currencyField: 'ZC01_CurrencyCode', quantityField: 'ZC01_UnitOfMeasure' },
                { conditionType: 'ZC02', valueField: 'ZC02_Value', currencyField: 'ZC02_CurrencyCode', quantityField: 'ZC02_UnitOfMeasure' },
                { conditionType: 'ZP00', valueField: 'ZP00_Value', currencyField: 'ZP00_CurrencyCode', quantityField: 'ZP00_UnitOfMeasure' }
            ];
        }
        
        // 默认：不更新任何定价类型
        return [];
    }

    /**
     * 统一查询 PISalesOrderRel 表获取所有需要的字段
     * @param {Array} businessDataList - 业务数据列表
     * @returns {Promise<Array>} PISalesOrderRel 记录列表
     */
    async getPISalesOrderRelRecords(businessDataList) {
        const PISalesOrderRel = cds.entities['com.sap.zictm.PISalesOrderRel'];
        const records = [];
        
        for (const businessData of businessDataList) {
            const piOrder = businessData.PIOrder || '';
            const piOrderItem = String(businessData.PIOrderItem || '');
            
            if (piOrder && piOrderItem) {
                const record = await cds.run(
                    SELECT.one.from(PISalesOrderRel)
                        .columns(['PIOrder', 'PIOrderItem', 'PurchaseOrderItem1', 
                                 'SalesOrder', 'SalesOrderItem', 
                                 'SalesOrder1', 'SalesOrderItem1', 
                                 'SalesOrder2', 'SalesOrderItem2'])
                        .where({ PIOrder: piOrder, PIOrderItem: piOrderItem })
                );
                
                if (record) {
                    records.push(record);
                }
            }
        }
        
        return records;
    }

    /**
     * 从查询结果中构建行项目号映射
     * @param {Array} businessDataList - 业务数据列表
     * @param {Array} piSalesOrderRelRecords - PISalesOrderRel / SDDocRel 记录列表
     * @param {string} zrfcid - 业务流程ID
     * @param {string} canum - 步骤号
     * @param {string} salesOrderNumber - 上一步单据号（销售订单号）
     * @param {Array} salesOrderItems - 销售订单 API 返回的行项目
     * @returns {Array} 行项目号映射列表
     */
    buildItemMappingFromRecords(businessDataList, piSalesOrderRelRecords, zrfcid, canum, salesOrderNumber, salesOrderItems = []) {
        
        const mappings = [];
        const step = parseInt(canum);
        
        // 调试日志
        console.log(`[buildItemMappingFromRecords] zrfcid: ${zrfcid}, canum: ${canum}`);
        console.log(`[buildItemMappingFromRecords] businessDataList 长度: ${businessDataList.length}`);
        console.log(`[buildItemMappingFromRecords] piSalesOrderRelRecords 长度: ${piSalesOrderRelRecords.length}`);
        console.log(`[buildItemMappingFromRecords] piSalesOrderRelRecords: ${JSON.stringify(piSalesOrderRelRecords)}`);
        
        for (const businessData of businessDataList) {
            // 服务类物料（保费 50199998/运费 50199999）不更新定价
            if (this.commonUtils.isServiceMaterial(businessData)) {
                console.log(`[buildItemMappingFromRecords] 跳过服务类物料行: PIOrder=${businessData.PIOrder}, PIOrderItem=${businessData.PIOrderItem}, SalesOrderItem=${businessData.SalesOrderItem}`);
                continue;
            }

            let salesOrder, salesOrderItem;
            
            // SD04/SD11：按上一步销售订单号获取的 SAP 行项目，用其采购订单行号匹配 SDDocRel 的公司间采购订单行号
            if (zrfcid === 'SD04' || zrfcid === 'SD11') {
                const businessSalesOrder = businessData.SalesOrder || '';
                const businessSalesOrderItem = String(businessData.SalesOrderItem || '');

                const relRecord = piSalesOrderRelRecords.find(
                    r => r.SalesOrder === businessSalesOrder && String(r.SalesOrderItem) === businessSalesOrderItem
                );
                const interPoItem = String(relRecord?.InterCompanyPurchaseOrderItem || '').replace(/^0+/, '');

                // SAP 销售订单行项目上的采购订单行号字段：UnderlyingPurchaseOrderItem（兼容 ReferenceSDDocumentItem）
                const apiItem = salesOrderItems.find(
                    i => String(i.UnderlyingPurchaseOrderItem || i.ReferenceSDDocumentItem || '').replace(/^0+/, '') === interPoItem
                );

                if (interPoItem && apiItem) {
                    mappings.push({
                        salesOrder: salesOrderNumber,
                        salesOrderItem: apiItem.SalesOrderItem,
                        businessData: businessData
                    });
                } else {
                    console.warn(`[buildItemMappingFromRecords] 未匹配到销售订单行项目: 查询用销售订单号=${salesOrderNumber}, SAP行项目数=${salesOrderItems.length}, SDDocRel键 SalesOrder=${businessSalesOrder}, SalesOrderItem=${businessSalesOrderItem}, InterCompanyPurchaseOrderItem=${interPoItem}`);
                }
            } else {
                // 使用 PIOrder 和 PIOrderItem 从 PISalesOrderRel 表查找
                const piOrder = businessData.PIOrder || '';
                const piOrderItem = String(businessData.PIOrderItem || '');
                
                console.log(`[buildItemMappingFromRecords] 查找条件: PIOrder=${piOrder}, PIOrderItem=${piOrderItem}`);
                
                const record = piSalesOrderRelRecords.find(
                    r => r.PIOrder === piOrder && r.PIOrderItem === piOrderItem
                );
                
                console.log(`[buildItemMappingFromRecords] 查找结果: ${record ? JSON.stringify(record) : 'null'}`);
                
                if (!record) {
                    console.warn(`未找到 PISalesOrderRel 记录: PIOrder=${piOrder}, PIOrderItem=${piOrderItem}`);
                    continue;
                }
                
                // 根据业务类型选择不同的销售订单字段组
                // 对外销售订单，使用 SalesOrder/SalesOrderItem
                switch (zrfcid) {
                    case 'SD03':
                        if (step === 10) {
                            salesOrder = record.SalesOrder;
                            salesOrderItem = record.SalesOrderItem;
                        } else if (step === 50) {
                            salesOrder = record.SalesOrder1;
                            salesOrderItem = record.SalesOrderItem1;
                        }
                        break;

                    case 'SD01':
                    case 'SD06':
                    case 'SD12':
                    case 'SD13':
                        salesOrder = record.SalesOrder1;
                        salesOrderItem = record.SalesOrderItem1;
                        break;

                    case 'SD08':
                        if (step === 30) {
                            salesOrder = record.SalesOrder1;
                            salesOrderItem = record.SalesOrderItem1;
                        } else if (step === 60) {
                            salesOrder = record.SalesOrder2;
                            salesOrderItem = record.SalesOrderItem2;
                        }
                        break;
                }
                
                if (salesOrder && salesOrderItem) {
                    mappings.push({
                        salesOrderItem: salesOrderItem,
                        salesOrder: salesOrder,
                        businessData: businessData
                    });
                } else {
                    console.log(`[buildItemMappingFromRecords] 销售订单号为空，跳过该行: PIOrder=${piOrder}, PIOrderItem=${piOrderItem}, salesOrder=${salesOrder}, salesOrderItem=${salesOrderItem}`);
                }
            }
        }
        
        console.log(`行项目映射结果: ${mappings.length} 条`);
        return mappings;
    }

    /**
     * 批量查询 SDDocRel 表获取对外销售订单号/行号
     * @param {Array} businessDataList - 业务数据列表
     * @returns {Promise<Array>} SDDocRel 记录列表
     */
    async getSDDocRelRecords(businessDataList) {
        const SDDocRel = cds.entities['com.sap.zictm.SDDocRel'];
        const salesOrders = [...new Set(businessDataList.map(i => i.SalesOrder).filter(v => v))];
        const salesOrderItems = [...new Set(businessDataList.map(i => String(i.SalesOrderItem || '')).filter(v => v))];
        if (salesOrders.length === 0 || salesOrderItems.length === 0) {
            return [];
        }
        const records = await cds.run(
            SELECT.from(SDDocRel).where({
                SalesOrder: { in: salesOrders },
                SalesOrderItem: { in: salesOrderItems }
            })
        );
        console.log(`[SalesOrderPricingUpdateService] SDDocRel 查询完成, 命中: ${(records || []).length} 条`);
        return records || [];
    }

    /**
     * 通过 OData API 获取销售订单行项目数据
     * @param {string} salesOrderNumber - 销售订单号
     * @returns {Array} 行项目记录数组（含 SalesOrderItem、PurchaseOrderItem）
     */
    async getSalesOrderItemsFromAPI(salesOrderNumber) {
        try {
            const itemUrl = `/sap/opu/odata/sap/API_SALES_ORDER_SRV/A_SalesOrder('${salesOrderNumber}')/to_Item`;
            console.log('[SalesOrderPricingUpdateService] 查询销售订单行项目 URL:', itemUrl);

            const response = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: itemUrl,
                    headers: {
                        'Accept': 'application/json',
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true;
                    }
                }
            );

            if (response.status < 200 || response.status >= 300) {
                console.error(`[SalesOrderPricingUpdateService] 获取销售订单 ${salesOrderNumber} 行项目失败，状态码: ${response.status}，响应: ${JSON.stringify(response.data).substring(0, 500)}`);
                return [];
            }

            const data = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
            const items = data?.d?.results || [];
            console.log(`[SalesOrderPricingUpdateService] 获取销售订单 ${salesOrderNumber} 行项目 ${items.length} 条`);
            return items;
        } catch (error) {
            console.error('[SalesOrderPricingUpdateService] 获取销售订单行项目失败:', error);
            return [];
        }
    }

    parseError(errorData) {
        if (!errorData) return '未知错误';
        
        if (typeof errorData === 'string') {
            try {
                errorData = JSON.parse(errorData);
            } catch (e) {
                return errorData;
            }
        }

        if (errorData?.error?.message?.value) {
            return errorData.error.message.value;
        } else if (errorData?.error?.message) {
            return errorData.error.message;
        } else if (errorData?.message) {
            return errorData.message;
        } else {
            return JSON.stringify(errorData);
        }
    }

    async getMaterialBaseUnit(materialNumber) {
        if (!materialNumber) {
            return null;
        }

        try {
            const url = `/sap/opu/odata/sap/API_PRODUCT_SRV/A_Product('${materialNumber}')`;
            const response = await this.commonUtils.executeHttpRequestWithRetry({
                destinationName: this.commonUtils.getDestinationName()
            }, {
                method: 'GET',
                url: url,
                headers: {
                    'sap-language': 'ZH',
                    'Accept': 'application/json'
                }
            });

            const baseUnit = response.data?.d?.BaseUnit;
            console.log('[SalesOrderPricingUpdateService] 物料主数据查询:', materialNumber, 'BaseUnit:', baseUnit);
            return baseUnit;
        } catch (error) {
            console.warn('[SalesOrderPricingUpdateService] 获取物料主数据失败:', materialNumber, error.message);
            return null;
        }
    }
}

module.exports = SalesOrderPricingUpdateService;