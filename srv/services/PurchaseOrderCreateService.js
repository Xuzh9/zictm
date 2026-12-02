const cds = require('@sap/cds');
const { SELECT, UPDATE, INSERT } = cds.ql;
const CommonUtils = require('../handlers/CommonUtils');

class PurchaseOrderCreateService {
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

            console.log('[PurchaseOrderService] 开始执行, zrfcid:', zrfcid, 'canum:', canum, 'zdfjy:', zdfjy);

            // 读取 ProcessConfig 表获取业务表名
            const businessTable = await this.commonUtils.getBusinessTableName(zrfcid, true);
            if (!businessTable) {
                return {
                    code: 'E',
                    message: `未找到业务流程配置: ${zrfcid}`,
                    objkey: ''
                };
            }

            // 读取业务表数据
            const businessDataResult = await this.getBusinessData(businessTable, zrfcLogid);
            if (businessDataResult.code === 'E') {
                return {
                    code: 'E',
                    message: businessDataResult.message,
                    objkey: ''
                };
            }
            const businessDataList = businessDataResult.businessData;
            console.log('[PurchaseOrderService] 业务数据条数:', businessDataList.length);

            // 借贷项订单（CR/DR）不产生采购订单，直接跳过
            const salesOrderType = businessDataList[0]?.SalesOrderType;
            if (salesOrderType === 'CR' || salesOrderType === 'DR') {
                console.log(`[PurchaseOrderService] 销售订单类型 ${salesOrderType} 为借贷项订单，步骤跳过`);
                return {
                    code: 'S',
                    message: `销售订单类型 ${salesOrderType} 为借贷项订单，跳过采购订单创建`,
                    objkey: ''
                };
            }

            // 根据 zdfjy 和 canum 查找 MPTStepConfig 配置
            const mptStepConfig = await this.commonUtils.getMPTStepConfig(zdfjy, canum);

            // 构建采购订单数据，同时获取行号映射和计算后的价格
            const { purchaseOrderData, itemPrices } = await this.buildPurchaseOrderData(businessDataList, mptStepConfig, zrfcid, zdfjy, canum);

            // 全部行项目为服务类物料（保费/运费）时无采购订单行项目，不调用创建 API，直接跳过
            if (!purchaseOrderData._PurchaseOrderItem || purchaseOrderData._PurchaseOrderItem.length === 0) {
                console.log('[PurchaseOrderService] 所有行项目均为服务类物料（保费/运费），跳过采购订单创建');
                return {
                    code: 'S',
                    message: '所有行项目均为服务类物料（保费/运费），跳过采购订单创建',
                    objkey: ''
                };
            }
            
            // 调试：打印请求数据
            console.log('[PurchaseOrderService] 请求数据:', JSON.stringify(purchaseOrderData, null, 2));
            console.log('[PurchaseOrderService] 行项目价格:', JSON.stringify(itemPrices, null, 2));

            // 获取 CSRF token
            const csrfResult = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: '/sap/opu/odata4/sap/api_purchaseorder_2/srvd_a2x/sap/purchaseorder/0001/$metadata',
                    headers: {
                        'X-CSRF-Token': 'Fetch'
                    }
                }
            );
            console.log('[PurchaseOrderService] CSRF token 获取成功, status:', csrfResult.status);

            // 提取 cookie 和 CSRF token
            const cookies = csrfResult.headers['set-cookie'] || [];
            const cookieString = cookies.map(cookie => cookie.split(';')[0]).join('; ');
            const csrfToken = csrfResult.headers['x-csrf-token'];
            
            // 调试：打印请求头
            console.log('[PurchaseOrderService] 请求头:', {
                'X-CSRF-Token': csrfToken,
                'Accept': 'application/json',
                'Cookie': cookieString,
                'sap-language': 'ZH'
            });
            
            // 直接传递对象，跟 MaterialDocumentService 保持一致
            const result = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'POST',
                    url: '/sap/opu/odata4/sap/api_purchaseorder_2/srvd_a2x/sap/purchaseorder/0001/PurchaseOrder',
                    data: purchaseOrderData,
                    headers: {
                        'X-CSRF-Token': csrfToken,
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        'Cookie': cookieString,
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true; // 接受所有状态码
                    }
                }
            );

            if (result.status >= 200 && result.status < 300) {
                // OData V4 响应格式
                const purchaseOrder = result.data.PurchaseOrder || '';
                
                // 根据 zrfcid 执行不同的更新操作
                switch (zrfcid) {
                    case 'SD01':
                        // 更新 PISalesOrderRel 表
                        await this.updatePISalesOrderRel(purchaseOrder, businessDataList, zrfcid, canum);
                        break;
                    case 'SD06':
                    case 'SD12':
                        // 更新 PISalesOrderRel 表 + 回写计算后的调价
                        await this.updatePISalesOrderRel(purchaseOrder, businessDataList, zrfcid, canum);
                        await this.updateBusinessTableCalcPrice(businessTable, itemPrices, zrfcid);
                        break;
                    case 'SD08':
                        // 更新 PISalesOrderRel 表，仅步骤40回写计算后的调价
                        await this.updatePISalesOrderRel(purchaseOrder, businessDataList, zrfcid, canum);
                        if (parseInt(canum) === 40) {
                            await this.updateBusinessTableCalcPrice(businessTable, itemPrices, zrfcid);
                        }
                        break;
                    case 'SD02':
                        // 更新 SDDocRel 表的公司间采购订单号/行号
                        await this.updateSDDocRel(purchaseOrder, businessDataList, zrfcid);
                        break;
                    case 'SD04':
                        // 更新 SDDocRel 表的公司间采购订单号/行号 + 回写计算后的调价
                        await this.updateSDDocRel(purchaseOrder, businessDataList, zrfcid);
                        await this.updateBusinessTableCalcPrice(businessTable, itemPrices, zrfcid);
                        break;
                    case 'SD11':
                        // 更新 SDDocRel 表的公司间采购订单号/行号 + 回写计算后的调价
                        await this.updateSDDocRel(purchaseOrder, businessDataList, zrfcid);
                        await this.updateBusinessTableCalcPrice(businessTable, itemPrices, zrfcid);
                        break;
                }

                return {
                    code: 'S',
                    message: '采购订单创建成功',
                    objkey: purchaseOrder
                };
            } else {
                let errorMessage = `API 调用失败: ${result.status}`;
                if (result.data && result.data.error) {
                    const error = result.data.error;
                    const messages = [];
                    // 取主错误消息
                    if (error.message && error.message.value) {
                        messages.push(error.message.value);
                    } else if (error.message) {
                        messages.push(error.message);
                    }
                    // 取 details 中的消息
                    if (error.details && error.details.length > 0) {
                        const detailMessages = error.details.map(d => d.message).filter(m => m);
                        if (detailMessages.length > 0) {
                            messages.push(...detailMessages);
                        }
                    }
                    // 拼接所有消息
                    if (messages.length > 0) {
                        errorMessage = messages.join('; ');
                    }
                    if (error.code) {
                        errorMessage = `${errorMessage} (${error.code})`;
                    }
                } else if (result.data && result.data.message) {
                    errorMessage = result.data.message;
                }
                errorMessage = errorMessage.substring(0, 500);
                return {
                    code: 'E',
                    message: errorMessage,
                    objkey: ''
                };
            }
        } catch (error) {
            console.error('PurchaseOrderService 执行失败:', error);
            // 调试：打印完整错误信息
            console.error('[PurchaseOrderService] 错误详情:', {
                message: error.message,
                code: error.code,
                response: error.response ? {
                    status: error.response.status,
                    headers: error.response.headers,
                    data: error.response.data
                } : null,
                config: error.config ? {
                    method: error.config.method,
                    url: error.config.url,
                    headers: error.config.headers
                } : null
            });
            let errorMessage = error.message ? error.message.substring(0, 500) : '未知错误';
            if (error.response && error.response.data && error.response.data.error) {
                const errorData = error.response.data.error;
                const messages = [];
                // 取主错误消息
                if (errorData.message && errorData.message.value) {
                    messages.push(errorData.message.value);
                } else if (errorData.message) {
                    messages.push(errorData.message);
                }
                // 取 details 中的消息
                if (errorData.details && errorData.details.length > 0) {
                    const detailMessages = errorData.details.map(d => d.message).filter(m => m);
                    if (detailMessages.length > 0) {
                        messages.push(...detailMessages);
                    }
                }
                // 拼接所有消息
                if (messages.length > 0) {
                    errorMessage = messages.join('; ');
                }
                if (errorData.code) {
                    errorMessage = `${errorMessage} (${errorData.code})`;
                }
                errorMessage = errorMessage.substring(0, 500);
            }
            return {
                code: 'E',
                message: errorMessage,
                objkey: ''
            };
        }
    }

    async getBusinessData(businessTable, objkey) {
        try {
            const BusinessEntity = cds.entities[businessTable];
            
            if (!BusinessEntity) {
                return {
                    code: 'E',
                    message: `业务表实体不存在: ${businessTable}`,
                    businessData: []
                };
            }

            const businessData = await cds.run(
                SELECT.from(BusinessEntity).where({ zrfc_logid: objkey })
            );

            if (!businessData || businessData.length === 0) {
                return {
                    code: 'E',
                    message: `未找到业务数据: ${businessTable}, zrfc_logid=${objkey}`,
                    businessData: []
                };
            }

            return {
                code: 'S',
                message: '查询成功',
                businessData
            };
        } catch (error) {
            console.error('读取业务数据失败:', error);
            return {
                code: 'E',
                message: `读取业务数据失败: ${error.message}`,
                businessData: []
            };
        }
    }

    async buildPurchaseOrderData(businessDataList, mptStepConfig, zrfcid, zdfjy, canum = null) {
        console.log('[PurchaseOrderService] buildPurchaseOrderData - 开始执行');
        console.log('[PurchaseOrderService] buildPurchaseOrderData - zdfjy 参数值:', zdfjy);
        console.log('[PurchaseOrderService] buildPurchaseOrderData - zrfcid:', zrfcid);
        console.log('[PurchaseOrderService] buildPurchaseOrderData - mptStepConfig:', JSON.stringify(mptStepConfig));
        
        // 获取第一行数据作为主数据
        const mainData = businessDataList[0];
        
        // 判断是否为退货场景（SD11 不按 CBRE 走退货逻辑）
        const isReturn = zrfcid !== 'SD11' && mainData.SalesOrderType === 'CBRE';
        
        // 存储计算后的价格映射，用于后续更新 OutboundDelivery 表
        const itemPrices = [];
        
        // 构建采购订单行项目数据（根据 zrfcid 使用不同的字段映射）
        const purchaseOrderItems = [];
        for (const item of businessDataList) {
            // 服务类物料（保费 50199998/运费 50199999）不产生采购订单行项目
            if (this.commonUtils.isServiceMaterial(item)) {
                console.log(`[PurchaseOrderService] 跳过服务类物料行: PIOrder=${item.PIOrder}, PIOrderItem=${item.PIOrderItem}, Material=${item.Material || item.Product}`);
                continue;
            }

            // 根据 zrfcid 选择不同的字段映射
            // 销售订单行项目类型/类别（用于 CBLN/CBXN 服务类物料判断）
            const itemTypeOrCategory = item.SalesOrderItemType || item.SalesOrderItemCategory || '';
            let poItemNumber, material, netPriceAmount, unitOfMeasure, priceUnitQty, conditionCurrency = item.TransactionCurrency || "";
            switch (zrfcid) {
                case 'SD01':
                    poItemNumber = item.PIOrderItem;
                    material = item.Material || "";
                    netPriceAmount = parseFloat((item.PurchasePrice ? parseFloat(item.PurchasePrice) : 0).toFixed(2));
                    priceUnitQty = item.NetPriceQuantity || 1;
                    // unitOfMeasure = item.RequestedQuantityUnit;
                    // 有值用业务表单位，没有则取物料主数据基本单位 add by zengcf 20260930
                    unitOfMeasure = item.RequestedQuantityUnit || (await this.getMaterialBaseUnit(material)) || "";
                    break;
                case 'SD04':
                case 'SD11':
                    poItemNumber = item.SalesOrderItem;
                    material = item.Product || "";
                    const netAmount = item.NetAmount ? parseFloat(item.NetAmount) : 0;
                    const requestedQty = item.RequestedQuantity ? parseFloat(item.RequestedQuantity) : 1;
                    const zjgbl = mptStepConfig?.zjgbl ? parseFloat(mptStepConfig.zjgbl) : 100;
                    const zsl = mptStepConfig?.zsl ? parseFloat(mptStepConfig.zsl) : 0;
                    netPriceAmount = parseFloat(((requestedQty > 0 ? (netAmount / requestedQty) * (zjgbl / 100) / (1 + (zsl / 100)) : 0)).toFixed(2));
                    priceUnitQty = item.NetPriceQuantity || 1;
                    // 需要通过物料主数据 API 获取单位
                    const baseUnit = await this.getMaterialBaseUnit(material);
                    unitOfMeasure = baseUnit || "EA";
                    break;
                case 'SD06':
                case 'SD12':
                    poItemNumber = item.PIOrderItem;
                    material = item.Material || "";
                    const zp00Value = item.ZP00_Value ? parseFloat(item.ZP00_Value) : 0;
                    const sd06Zjgbl = mptStepConfig?.zjgbl ? parseFloat(mptStepConfig.zjgbl) : 100;
                    const sd06Zsl = mptStepConfig?.zsl ? parseFloat(mptStepConfig.zsl) : 0;
                    netPriceAmount = parseFloat((zp00Value * (sd06Zjgbl / 100) / (1 + (sd06Zsl / 100))).toFixed(2));
                    priceUnitQty = item.NetPriceQuantity || 1;
                    // unitOfMeasure = item.RequestedQuantityUnit;
                    // 有值用业务表单位，没有则取物料主数据基本单位 add by zengcf 20260930
                    unitOfMeasure = item.RequestedQuantityUnit || (await this.getMaterialBaseUnit(material)) || "";
                    break;
                case 'SD08': {
                    poItemNumber = item.PIOrderItem;
                    material = item.Material || "";
                    unitOfMeasure = item.RequestedQuantityUnit;
                    priceUnitQty = item.NetPriceQuantity || 1;
                    const step = parseInt(canum);
                    if (step === 10) {
                        netPriceAmount = parseFloat((item.PurchasePrice ? parseFloat(item.PurchasePrice) : 0).toFixed(2));
                    } else if (step === 40) {
                        const sd08Zjgbl = mptStepConfig?.zjgbl ? parseFloat(mptStepConfig.zjgbl) : 100;
                        netPriceAmount = parseFloat(((item.PurchasePrice ? parseFloat(item.PurchasePrice) : 0) * (sd08Zjgbl / 100)).toFixed(2));
                    } 
                    break;
                }
            }

            // 销售订单行项目类别为 CBLN/CBXN/CRLN/CRXN/RBLN（服务类）时，净价取物料主数据评估视图标准价，价格单位取 PriceUnitQty
            if (itemTypeOrCategory === 'CBLN' || itemTypeOrCategory === 'CBXN' || itemTypeOrCategory === 'CRLN' || itemTypeOrCategory === 'CRXN' || itemTypeOrCategory === 'RBLN') {
                const valuationArea = isReturn ? (mptStepConfig?.umwrk || "") : (mptStepConfig?.lifnr || "");
                const valuation = await this.getMaterialValuation(material, valuationArea);
                if (valuation) {
                    netPriceAmount = valuation.standardPrice;
                    priceUnitQty = valuation.priceUnitQty;
                    conditionCurrency = "CNY";
                    console.log(`[PurchaseOrderService] CBLN/CBXN/CRLN/CRXN/RBLN 行使用物料标准价: material=${material}, ValuationArea=${valuationArea}, StandardPrice=${netPriceAmount}, PriceUnitQty=${priceUnitQty}`);
                }
            }

            // 保存计算后的价格映射（用于后续更新）
            itemPrices.push({
                SalesOrder: item.SalesOrder,
                SalesOrderItem: item.SalesOrderItem,
                PIOrder: item.PIOrder,
                PIOrderItem: item.PIOrderItem,
                PurchasePrice: netPriceAmount
            });

            purchaseOrderItems.push({
                PurchaseOrderItem: poItemNumber || "",
                // SD11 退货采购订单：行项目标记为退货项目
                ...(zrfcid === 'SD11' ? { IsReturnsItem: true } : {}),
                Material: material,
                Plant: isReturn ? (mptStepConfig?.lifnr || "") : (mptStepConfig?.umwrk || ""),
                // 库存地点：SD11 固定 CD01；其他流程优先取步骤配置 umlgo
                StorageLocation: zrfcid === 'SD11'
                    ? "CD01"
                    : (mptStepConfig?.umlgo || item.ReceivingStorageLocation || item.StorageLocation || ""),
                PurchaseOrderQuantityUnit: unitOfMeasure || "",
                TaxCode: mptStepConfig?.mwskz || "",
                OrderQuantity: item.RequestedQuantity ? parseFloat(item.RequestedQuantity) : 0,
                //NetPriceAmount: netPriceAmount,
                //DocumentCurrency: item.TransactionCurrency || "",
                _PurchaseOrderScheduleLineTP: [{
                    PurchaseOrderItem: poItemNumber || "",
                    ScheduleLine: "1",
                    // 计划行交付日期：SD04/SD11 取当前日期，其他取确认交付日期
                    // ScheduleLineDeliveryDate: zrfcid === 'SD04' || zrfcid === 'SD11'
                    //     ? new Date().toISOString().slice(0, 10)
                    //     : (item.ConfirmedDeliveryDate || "")
                    // 固定值 9999-12-31
                    //ScheduleLineDeliveryDate: '9999-12-31'
                }],
                _PurOrdPricingElement: (() => {
                    const pricingElements = [];

                    // PMP0 定价条件
                    if (netPriceAmount) {
                        pricingElements.push({
                            PurchaseOrderItem: poItemNumber || "",
                            ConditionType: "PMP0",
                            ConditionBaseAmount: netPriceAmount,
                            ConditionCurrency: conditionCurrency,
                            ConditionQuantity: priceUnitQty,  // 价格单位（CBLN/CBXN 取物料主数据 PriceUnitQty，其他取业务表 NetPriceQuantity）add by zengcf 20260929
                            ConditionQuantityUnit: unitOfMeasure || ""
                        });
                    }

                    // ZQU1/ZQU2 定价条件
                    if (mptStepConfig?.taxFreightAmt) {
                        const taxFreightAmt = parseFloat(mptStepConfig.taxFreightAmt);
                        pricingElements.push({
                            PurchaseOrderItem: poItemNumber || "",
                            ConditionType: "ZQU1",
                            ConditionBaseAmount: taxFreightAmt,
                            ConditionCurrency: item.TransactionCurrency || "",
                            FreightSupplier: "600000"
                        }, {
                            PurchaseOrderItem: poItemNumber || "",
                            ConditionType: "ZQU2",
                            ConditionBaseAmount: taxFreightAmt,
                            ConditionCurrency: item.TransactionCurrency || "",
                            FreightSupplier: "600000"
                        });
                    }

                    return pricingElements;
                })()
            });
        }

        // 构建采购订单主数据（包含行项目）
        console.log('[PurchaseOrderService] buildPurchaseOrderData - 即将使用 zdfjy:', zdfjy);
        console.log('[PurchaseOrderService] buildPurchaseOrderData - zdfjy 类型:', typeof zdfjy);
        
        let purchaseOrderData = {
            PurchaseOrderType: zrfcid === 'SD11' ? "Z08" : "Z09",
            PurchasingOrganization: isReturn ? (mptStepConfig?.bukrs || "") : (mptStepConfig?.ekorg || ""),
            PurchasingGroup: mptStepConfig?.ekgrp || "",
            Supplier: isReturn ? (mptStepConfig?.umwrk || "") : (mptStepConfig?.lifnr || ""),
            //DocumentCurrency: mainData.TransactionCurrency || "",
            YY1_FD_ZDFJY2_PDH: zdfjy || "",
            YY1_FD_ZRFCID_PDH: zrfcid || "",
            // SD08 canum=10 赋值 N，其他流程/步骤赋值 Y
            YY1_FD_SGGZ_PDH: (zrfcid === 'SD08' && parseInt(canum) === 10) ? 'N' : 'Y',
            // SD11 不赋值供货工厂
            SupplyingPlant: zrfcid === 'SD11' ? "" : (isReturn ? (mptStepConfig?.umwrk || "") : (mptStepConfig?.lifnr || "")),
            _PurchaseOrderItem: purchaseOrderItems
        };

        // 如果存在 MPTStepConfig，应用主数据字段映射
        if (mptStepConfig && mptStepConfig.mainDataMapping) {
            try {
                const mainDataMapping = JSON.parse(mptStepConfig.mainDataMapping);
                Object.keys(mainDataMapping).forEach(targetField => {
                    const sourceField = mainDataMapping[targetField];
                    if (mainData[sourceField] !== undefined && mainData[sourceField] !== null) {
                        purchaseOrderData[targetField] = mainData[sourceField];
                    }
                });
            } catch (e) {
                console.error('解析主数据映射失败:', e);
            }
        }

        // 返回采购订单数据和计算后的价格映射
        return { purchaseOrderData, itemPrices };
    }

    async updatePISalesOrderRel(purchaseOrder, businessDataList, zrfcid, canum = null) {
        try {
            const PISalesOrderRel = cds.entities['com.sap.zictm.PISalesOrderRel'];
            const { INSERT, UPDATE } = cds.ql;
            
            for (const item of businessDataList) {
                // 服务类物料（保费/运费）无采购订单行项目，不回写关系表
                if (this.commonUtils.isServiceMaterial(item)) {
                    console.log(`[updatePISalesOrderRel] 跳过服务类物料行: PIOrder=${item.PIOrder}, PIOrderItem=${item.PIOrderItem}`);
                    continue;
                }

                // 使用 PIOrderItem 作为采购订单行项目号，添加前导零使其长度为5位
                const poItemNumber = String(item.PIOrderItem).padStart(5, '0');
                
                // 构建更新数据
                let updateData;
                if (zrfcid === 'SD08' && canum === 40) {
                    updateData = {
                        PurchaseOrder2: purchaseOrder,
                        PurchaseOrderItem2: poItemNumber
                    };
                } else {
                    updateData = {
                        PurchaseOrder1: purchaseOrder,
                        PurchaseOrderItem1: poItemNumber
                    };
                }
                
                // 先尝试更新
                const updateResult = await cds.run(
                    UPDATE(PISalesOrderRel)
                        .set(updateData)
                        .where({
                            PIOrder: item.PIOrder,
                            PIOrderItem: item.PIOrderItem
                        })
                );
                
                // 如果没有更新到数据（表中没有该记录），则插入新记录
                if (updateResult?.affectedRows === 0 || !updateResult) {
                    // 根据 zrfcid 和 step 决定使用哪些字段
                    const insertData = {
                        zrfc_logid: this.zrfcLogid,
                        PIOrder: item.PIOrder,
                        PIOrderItem: item.PIOrderItem
                    };
                    
                    if (zrfcid === 'SD08' && canum === 40) {
                        insertData.PurchaseOrder2 = purchaseOrder;
                        insertData.PurchaseOrderItem2 = poItemNumber;
                    } else {
                        insertData.PurchaseOrder1 = purchaseOrder;
                        insertData.PurchaseOrderItem1 = poItemNumber;
                    }
                    
                    await cds.run(
                        INSERT.into(PISalesOrderRel).entries(insertData)
                    );
                }
            }
            
            console.log(`已更新/插入 PISalesOrderRel 表: ${businessDataList.length} 条记录`);
        } catch (error) {
            console.error('更新 PISalesOrderRel 表失败:', error);
        }
    }

    /**
     * SD02/SD04：更新数帝单据关系表 SDDocRel 的公司间采购订单号/行号（无记录则新增）
     * 以业务表（销售出库单）主键 SalesOrder + SalesOrderItem 为键
     */
    async updateSDDocRel(purchaseOrder, businessDataList, zrfcid) {
        try {
            const SDDocRel = cds.entities['com.sap.zictm.SDDocRel'];
            const { INSERT, UPDATE } = cds.ql;

            for (const item of businessDataList) {
                // 服务类物料（保费/运费）无采购订单行项目，不回写关系表
                if (this.commonUtils.isServiceMaterial(item)) {
                    console.log(`[PurchaseOrderCreateService.updateSDDocRel] 跳过服务类物料行: SalesOrder=${item.SalesOrder}, SalesOrderItem=${item.SalesOrderItem}`);
                    continue;
                }

                const docSalesOrder = item.SalesOrder || '';
                const docSalesOrderItem = item.SalesOrderItem || '';

                if (!docSalesOrder || !docSalesOrderItem) {
                    console.warn('[PurchaseOrderService.updateSDDocRel] 业务数据主键为空，跳过');
                    continue;
                }

                // 采购订单行项目号取业务表行号后5位（与 SAP PO 行号 NUMC(5) 一致）
                const poItemNumber = String(docSalesOrderItem).slice(-5);

                // 先尝试更新
                const updateResult = await cds.run(
                    UPDATE(SDDocRel)
                        .set({
                            InterCompanyPurchaseOrder: purchaseOrder,
                            InterCompanyPurchaseOrderItem: poItemNumber
                        })
                        .where({ SalesOrder: docSalesOrder, SalesOrderItem: docSalesOrderItem })
                );

                // 如果没有更新到数据（表中没有该记录），则插入新记录
                if (updateResult?.affectedRows === 0 || !updateResult) {
                    await cds.run(
                        INSERT.into(SDDocRel).entries({
                            SalesOrder: docSalesOrder,
                            SalesOrderItem: docSalesOrderItem,
                            InterCompanyPurchaseOrder: purchaseOrder,
                            InterCompanyPurchaseOrderItem: poItemNumber,
                            zrfcid: zrfcid,
                            zrfc_logid: this.zrfcLogid
                        })
                    );
                }
            }

            console.log(`[PurchaseOrderService.updateSDDocRel] 已更新/插入 SDDocRel 表: ${businessDataList.length} 条记录`);
        } catch (error) {
            console.error('[PurchaseOrderService.updateSDDocRel] 更新 SDDocRel 表失败:', error);
        }
    }

    /**
     * 将计算后的调价回写到当前流程配置的业务表 calcPrice（计算单价）字段
     * 仅 SD04/SD11/SD06/SD12 及 SD08 步骤40 调用，PurchasePrice 不在此处更新，
     * 供后续 SalesOrderPricingUpdateService 读取（calcPrice 有值时优先）
     * @param {string} businessTable - 业务表名（ProcessConfig.businessTable1）
     * @param {Array} itemPrices - 行项目价格映射（含计算后的净价）
     * @param {string} zrfcid - 业务流程 ID（用于区分业务表主键）
     */
    async updateBusinessTableCalcPrice(businessTable, itemPrices, zrfcid) {
        try {
            const entity = cds.entities[`com.sap.zictm.${businessTable}`];
            if (!entity) {
                console.warn(`[PurchaseOrderService.updateBusinessTableCalcPrice] 业务表 ${businessTable} 不存在，跳过价格回写`);
                return;
            }

            // SD04/SD11 业务表（OutboundDelivery）以 SalesOrder+SalesOrderItem 为主键，
            // 其他流程业务表（SalesOrderCreate 等）以 PIOrder+PIOrderItem 为主键
            const isDeliveryFlow = zrfcid === 'SD04' || zrfcid === 'SD11';

            for (const item of itemPrices) {
                // 未计算出价格的行（如 SD02）不回写，避免把 PurchasePrice 置空
                if (item.PurchasePrice === undefined || item.PurchasePrice === null || isNaN(item.PurchasePrice)) {
                    continue;
                }

                const whereCondition = isDeliveryFlow
                    ? { SalesOrder: item.SalesOrder, SalesOrderItem: item.SalesOrderItem }
                    : { PIOrder: item.PIOrder, PIOrderItem: item.PIOrderItem };

                const affectedRows = await cds.run(
                    UPDATE(entity)
                        .set({ calcPrice: item.PurchasePrice })
                        .where(whereCondition)
                );

                console.log(`[PurchaseOrderService.updateBusinessTableCalcPrice] 回写 ${businessTable}: ${JSON.stringify(whereCondition)}, calcPrice=${item.PurchasePrice}, 更新行数: ${affectedRows}`);
            }
        } catch (error) {
            console.error('[PurchaseOrderService.updateBusinessTableCalcPrice] 回写业务表 calcPrice 失败:', error);
        }
    }

    // 查询物料主数据 API 获取 BaseUnit
    async getMaterialBaseUnit(materialNumber) {
        if (!materialNumber) {
            return null;
        }
        
        try {
            const url = `/sap/opu/odata/sap/API_PRODUCT_SRV/A_Product('${materialNumber}')`;
            console.log('[PurchaseOrderCreateService] 查询物料主数据:', url);
            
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
            console.log('[PurchaseOrderCreateService] 物料主数据查询结果:', materialNumber, 'BaseUnit:', baseUnit);
            return baseUnit;
        } catch (error) {
            console.warn('[PurchaseOrderCreateService] 获取物料主数据失败:', materialNumber, error.message);
            return null;
        }
    }

    // 查询物料主数据评估视图（to_Valuation），按 ValuationArea（工厂）过滤，获取标准价 StandardPrice 和价格单位 PriceUnitQty
    async getMaterialValuation(materialNumber, valuationArea) {
        if (!materialNumber) {
            return null;
        }

        try {
            let url = `/sap/opu/odata/sap/API_PRODUCT_SRV/A_Product('${materialNumber}')/to_Valuation`;
            if (valuationArea) {
                url += `?$filter=ValuationArea eq '${valuationArea}'`;
            }
            console.log('[PurchaseOrderCreateService] 查询物料评估数据:', url);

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

            const valuation = response.data?.d?.results?.[0];
            if (!valuation) {
                console.warn('[PurchaseOrderCreateService] 未找到物料评估数据:', materialNumber, 'ValuationArea:', valuationArea);
                return null;
            }

            const standardPrice = valuation.StandardPrice !== undefined && valuation.StandardPrice !== null
                ? parseFloat(parseFloat(valuation.StandardPrice).toFixed(2)) : null;
            const priceUnitQty = valuation.PriceUnitQty ? parseInt(valuation.PriceUnitQty, 10) : null;
            console.log('[PurchaseOrderCreateService] 物料评估数据:', materialNumber, 'ValuationArea:', valuationArea, 'StandardPrice:', standardPrice, 'PriceUnitQty:', priceUnitQty);
            return { standardPrice, priceUnitQty };
        } catch (error) {
            console.warn('[PurchaseOrderCreateService] 获取物料评估数据失败:', materialNumber, error.message);
            return null;
        }
    }
}

module.exports = PurchaseOrderCreateService;
