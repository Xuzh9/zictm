const cds = require('@sap/cds');
const { SELECT } = cds.ql;
const CommonUtils = require('../handlers/CommonUtils');

class MaterialDocumentService {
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
            // 入参只包含指定字段
            const { zrfcid, canum, serviceName, readsteps, objkey, zrfcLogid } = inputData;
            
            // 保存 zrfcLogid 到实例变量，供后续查询使用
            this.zrfcLogid = zrfcLogid;

            // 读取 ProcessConfig 表获取业务表名（SD11 固定从 OutboundDelivery 销售出库单表取数）
            const businessTable = zrfcid === 'SD11' ? 'OutboundDelivery' : await this.getBusinessTable(zrfcid);
            if (!businessTable) {
                return {
                    code: 'E',
                    message: `未找到业务流程配置: ${zrfcid}`,
                    objkey: ''
                };
            }

            // 读取业务表数据
            const businessDataResult = await this.getBusinessData(businessTable, objkey);
            if (businessDataResult.code === 'E') {
                return {
                    code: 'E',
                    message: businessDataResult.message,
                    objkey: ''
                };
            }
            const businessDataList = businessDataResult.businessData;

            // 按照 TransferOrder 和 TransferOrderItem 排序
            businessDataList.sort((a, b) => {
                const orderA = a.TransferOrder || '';
                const orderB = b.TransferOrder || '';
                if (orderA !== orderB) {
                    return orderA.localeCompare(orderB);
                }
                const itemA = a.TransferOrderItem || '';
                const itemB = b.TransferOrderItem || '';
                return itemA.localeCompare(itemB);
            });

            // 构建物料凭证数据（MM02 需要异步查询批次库存，SD11 需要上一步采购订单号 objkey）
            const materialDocData = await this.buildMaterialDocumentData(businessDataList, zrfcid, objkey);

            // 校验：没有行项目则不调用 API
            if (!materialDocData.to_MaterialDocumentItem || materialDocData.to_MaterialDocumentItem.length === 0) {
                return {
                    code: 'E',
                    message: '物料凭证行项目为空，未调用过账 API',
                    objkey: ''
                };
            }

            // 幂等校验：过账前先按 ReferenceDocument 查询是否已有未冲销的物料凭证，有则跳过过账
            // SD11（采购订单退货 161）不做此校验
            let existingMaterialDocument = '';
            if (zrfcid !== 'SD11') {
                existingMaterialDocument = await this.findUnreversedMaterialDocument(materialDocData.ReferenceDocument);
                if (existingMaterialDocument) {
                    const skipMessage = `参考凭证 ${materialDocData.ReferenceDocument} 已存在未冲销的物料凭证 ${existingMaterialDocument}，跳过过账`;
                    console.log(`[MaterialDocumentService] ${skipMessage}`);
                    return {
                        code: 'S',
                        message: skipMessage,
                        objkey: existingMaterialDocument
                    };
                }
            }

            // 使用 SAP Cloud SDK 的 executeHttpRequest 方法获取 CSRF token
            // 必须带 ?$top=1 限制返回量，否则 A_MaterialDocumentHeader 全量返回几十万条会 OOM
            const csrfResult = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: '/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/A_MaterialDocumentHeader?$top=1',
                    headers: {
                        'X-CSRF-Token': 'Fetch',
                        'Accept': 'application/json'
                    },
                    validateStatus: function (status) {
                        return true;
                    }
                }
            );

            if (csrfResult.status < 200 || csrfResult.status >= 300) {
                return {
                    code: 'E',
                    message: `获取 CSRF token 失败 (${csrfResult.status})`,
                    objkey: ''
                };
            }

            // 提取 cookie（需要在 POST 请求中带上）
            const cookies = csrfResult.headers['set-cookie'] || [];

            // 构建 cookie 字符串
            const cookieString = cookies.map(cookie => cookie.split(';')[0]).join('; ');
            
            console.log('[MaterialDocumentService] 物料凭证API调用请求JSON:', JSON.stringify(materialDocData, null, 2));
            
            const result = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'POST',
                    url: '/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/A_MaterialDocumentHeader',
                    data: materialDocData,
                    headers: {
                        'X-CSRF-Token': csrfResult.headers['x-csrf-token'],
                        'Accept': 'application/json',
                        'Cookie': cookieString,
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true; // 接受所有状态码，以便查看详细的错误信息
                    }
                }
            );

            console.log('[MaterialDocumentService] 物料凭证API调用结果:', JSON.stringify(result.data, null, 2));
            console.log('[MaterialDocumentService] 物料凭证API状态码:', result.status);

            if (result.status >= 200 && result.status < 300) {
                // 从响应数据中提取物料凭证号和年度
                const docData = result.data.d || result.data;
                const materialDocument = docData.MaterialDocument || '';
                const materialDocumentYear = docData.MaterialDocumentYear || '';
                // 拼接物料凭证号+年度
                const objkey = materialDocument && materialDocumentYear ? `${materialDocument}${materialDocumentYear}` : '';
                
                return {
                    code: 'S',
                    message: '物料凭证创建成功',
                    objkey: objkey
                };
            } else {
                // 提取详细的错误信息
                let errorMessage = `API 调用失败: ${result.status}`;
                
                // SAP OData API 错误结构可能是 result.data.error 或直接 result.data
                const errorObj = result.data?.error || result.data;
                
                if (errorObj) {
                    const errorMessages = [];
                    
                    // 收集主错误消息
                    if (errorObj.message?.value) {
                        errorMessages.push(errorObj.message.value);
                    } else if (errorObj.message) {
                        errorMessages.push(errorObj.message);
                    }
                    
                    // 收集 errordetails 中的详细错误（可能在 error 或 innererror 中）
                    const errorDetails = errorObj.errordetails || errorObj.innererror?.errordetails;
                    if (errorDetails && Array.isArray(errorDetails)) {
                        for (const detail of errorDetails) {
                            if (detail.message) {
                                errorMessages.push(detail.message);
                            }
                        }
                    }
                    
                    // 合并错误消息
                    if (errorMessages.length > 0) {
                        errorMessage = errorMessages.join('; ');
                    }
                    
                    // 添加错误代码
                    if (errorObj.code) {
                        errorMessage = `${errorMessage} (${errorObj.code})`;
                    }
                }
                
                // 限制错误消息长度，避免超过系统限制
                errorMessage = errorMessage.substring(0, 500);
                return {
                    code: 'E',
                    message: errorMessage,
                    objkey: ''
                };
            }
        } catch (error) {
            console.error('MaterialDocumentService 执行失败:', error);
            // 提取详细的错误信息
            let errorMessage = error.message ? error.message.substring(0, 500) : '未知错误';
            
            // 处理 HTTP 响应错误
            if (error.response && error.response.data && error.response.data.error) {
                const errorData = error.response.data.error;
                const errorMessages = [];
                
                // 添加主错误消息
                if (errorData.message && errorData.message.value) {
                    errorMessages.push(errorData.message.value);
                } else if (errorData.message) {
                    errorMessages.push(errorData.message);
                }
                
                // 添加 errordetails 中的详细错误
                if (errorData.errordetails && Array.isArray(errorData.errordetails)) {
                    for (const detail of errorData.errordetails) {
                        if (detail.message) {
                            errorMessages.push(detail.message);
                        }
                    }
                }
                
                // 合并错误消息
                if (errorMessages.length > 0) {
                    errorMessage = errorMessages.join('; ');
                }
                
                // 添加错误代码
                if (errorData.code) {
                    errorMessage = `${errorMessage} (${errorData.code})`;
                }
                
                // 限制错误消息长度，避免超过系统限制
                errorMessage = errorMessage.substring(0, 500);
            }
            
            return {
                code: 'E',
                message: errorMessage,
                objkey: ''
            };
        }
    }

    async getBusinessTable(zrfcid) {
        const ProcessConfig = cds.entities['com.sap.zictm.ProcessConfig'];
        const config = await cds.run(SELECT.one.from(ProcessConfig).where({ zrfcid }));
        return config ? config.businessTable1 : null;
    }

    async getBusinessData(businessTable, objkey) {
        try {
            // 动态获取业务表实体
            const BusinessEntity = cds.entities[businessTable];
            if (!BusinessEntity) {
                return {
                    code: 'E',
                    message: `业务表不存在: ${businessTable}`,
                    businessData: []
                };
            }

            // 根据不同业务表使用不同的查询条件
            let businessData;
            
            switch (businessTable) {
                case 'Transfer':
                    // Transfer 表优先使用 TransferOrder 作为查询条件，若为空则使用 zrfc_logid
                    if (objkey) {
                        businessData = await cds.run(SELECT.from(BusinessEntity).where({ TransferOrder: objkey }));
                    } else {
                        // 第一步执行时 objkey 为空，使用 zrfc_logid 查询
                        businessData = await cds.run(SELECT.from(BusinessEntity).where({ zrfc_logid: this.zrfcLogid }));
                    }
                    break;
                case 'PITransfer':
                    // PITransfer 表使用 zrfc_logid 查询
                    if (objkey) {
                        businessData = await cds.run(SELECT.from(BusinessEntity).where({ PIOrder: objkey }));
                    } else {
                        businessData = await cds.run(SELECT.from(BusinessEntity).where({ zrfc_logid: this.zrfcLogid }));
                    }
                case 'OutboundDelivery':
                    // SD11：OutboundDelivery 表按 zrfc_logid 查询（objkey 是采购订单号，不用于过滤业务表）
                    businessData = await cds.run(SELECT.from(BusinessEntity).where({ zrfc_logid: this.zrfcLogid }));
                    break;
                default:
                    // 默认使用 zrfc_logid 查询
                    businessData = await cds.run(SELECT.from(BusinessEntity).where({ zrfc_logid: this.zrfcLogid }));
            }

            if (!businessData || businessData.length === 0) {
                return {
                    code: 'E',
                    message: `未找到业务数据: ${objkey || this.zrfcLogid}`,
                    businessData: []
                };
            }

            return {
                code: 'S',
                message: '获取业务数据成功',
                businessData
            };
        } catch (error) {
            console.error('获取业务数据失败:', error);
            return {
                code: 'E',
                message: error.message || '获取业务数据失败',
                businessData: []
            };
        }
    }

    /**
     * 按参考凭证查询是否已存在未冲销的物料凭证（fail-closed）
     * 一次 GET 头部 + expand 到行项目，按行项目 GoodsMovementIsCancelled（布尔值）判定：
     *   404 或 200+0 条 → SAP 里没有这个凭证 → 幂等校验通过（return ''）
     *   头部命中 → 查每个头部的行项目，任一 GoodsMovementIsCancelled 不为 true → 凭证未冲销，返回
     *   所有头部行项目全为 true → 全部已冲销 → return ''
     *   其他非 2xx / 超时 / 异常 → 抛错阻止过账，避免校验失效时静默生成重复凭证
     * @param {string} referenceDocument - 参考凭证号（MM02 为 PIOrder-ID 组合，MM01 为 TransferOrder）
     * @returns {Promise<string>} 已存在的未冲销物料凭证号（无则为空字符串）
     */
    async findUnreversedMaterialDocument(referenceDocument) {
        const refDoc = String(referenceDocument ?? '').trim();
        if (!refDoc) {
            throw new Error('参考凭证(ReferenceDocument)为空，无法执行幂等校验，已阻止过账');
        }

        try {
            const filter = encodeURIComponent(`ReferenceDocument eq '${refDoc.replace(/'/g, "''")}'`);
            const baseUrl = '/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/A_MaterialDocumentHeader';
            // 与参考地址保持一致：$select 只在头部取两个键，行项目走 $expand 全量返回
            const url = `${baseUrl}?$filter=${filter}&$expand=to_MaterialDocumentItem`;

            console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] 查询 referenceDocument='${refDoc}'`);
            console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] URL: ${url}`);

            const result = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: url,
                    headers: {
                        'Accept': 'application/json',
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true;
                    }
                }
            );

            // fail-closed：404 表示 SAP 里没有该参考凭证 → 允许过账
            if (result.status === 404) {
                console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] 未找到凭证(404), 允许过账, referenceDocument='${refDoc}'`);
                return '';
            }

            // 其他非 2xx → 校验不可信，直接报错阻止过账（不再静默放过）
            if (result.status < 200 || result.status >= 300) {
                const sapMessage = result.data?.error?.message?.value
                    || result.data?.error?.message
                    || '';
                throw new Error(`幂等校验查询失败 (HTTP ${result.status})，已阻止过账，referenceDocument='${refDoc}'${sapMessage ? `: ${sapMessage}` : ''}`);
            }

            const responseData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
            const headers = responseData?.d?.results || [];

            console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] 命中 ${headers.length} 条头部, referenceDocument='${refDoc}'`);

            // 0 条 → 幂等校验通过
            if (headers.length === 0) {
                return '';
            }

            // 遍历头部 + expand 的行项目，判定是否存在未冲销的行
            for (const header of headers) {
                const materialDocument = String(header.MaterialDocument || '').trim();
                const materialDocumentYear = String(header.MaterialDocumentYear || '').trim();
                if (!materialDocument || !materialDocumentYear) continue;

                const items = header.to_MaterialDocumentItem?.results || [];

                // 行项目 GoodsMovementIsCancelled 为布尔值：只要不是 true 就算未冲销
                // （兼容部分网关返回 'X'/'true' 字符串的情况）
                const isCancelled = (v) => {
                    if (v === true) return true;
                    const s = String(v ?? '').trim().toUpperCase();
                    return s === 'TRUE' || s === 'X';
                };
                const hasUncancelledItem = items.some(item => !isCancelled(item.GoodsMovementIsCancelled));

                if (hasUncancelledItem) {
                    console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] 找到未冲销物料凭证: ${materialDocument}${materialDocumentYear}, 行项目 ${items.length} 条`);
                    return `${materialDocument}${materialDocumentYear}`;
                }

                // 所有行都是 X → 整张已冲销 → 继续看下一条头部
                console.log(`[MaterialDocumentService.findUnreversedMaterialDocument] 凭证 ${materialDocument}${materialDocumentYear} 已全冲销，跳过`);
            }

            return '';
        } catch (error) {
            // fail-closed：超时/异常同样阻止过账，避免校验失效时静默生成重复凭证
            console.error('[MaterialDocumentService.findUnreversedMaterialDocument] 幂等校验异常，已阻止过账:', error.message);
            throw new Error(`幂等校验查询异常，已阻止过账，referenceDocument='${refDoc}': ${error.message}`);
        }
    }

    async buildMaterialDocumentData(businessDataList, zrfcid, objkey) {
        // 构建物料凭证头部数据（使用第一条记录的数据）
        const firstBusinessData = businessDataList[0];
        
        let formattedPostingDate;
        // SD11 过账日期取发货日期 DeliveryDate，其他流程取 PostingDate
        const postingDateValue = zrfcid === 'SD11' ? firstBusinessData.DeliveryDate : firstBusinessData.PostingDate;
        if (postingDateValue) {
            const dateObj = new Date(postingDateValue);
            // 格式：/Date(1234567890123)/
            formattedPostingDate = `/Date(${dateObj.getTime()})/`;
        } else {
            formattedPostingDate = `/Date(${new Date().getTime()})/`;
        }

        // 根据 zrfcid 选择 ReferenceDocument 字段
        // MM01 使用 TransferOrder
        // MM02 使用 PIOrder-ID 组合（PIOrder 是外部订单号，同一 PIOrder 可能对应多个 ID 批次拆分行，
        // 只用 PIOrder 做 ReferenceDocument 会查到多条历史物料凭证，幂等校验误判）
        let referenceDocument = '';
        switch (zrfcid) {
            case 'MM02':
                referenceDocument = String(firstBusinessData.ID || '');
                break;
            case 'SD11':
                // SD11 使用销售出库单号（OutboundDelivery.SalesOrder）
                referenceDocument = String(firstBusinessData.SalesOrder || '');
                break;
            case 'MM01':
            default:
                referenceDocument = firstBusinessData.TransferOrder || '';
                break;
        }
        
        const header = {
            PostingDate: formattedPostingDate,
            MaterialDocumentHeaderText: zrfcid === 'MM01' ? (firstBusinessData.Customer || '') : '',
            ReferenceDocument: referenceDocument,
            // GoodsMovementCode 必填：01 收货 / 02 发货。SD11 移动类型 161（退货给供应商）属于发货
            GoodsMovementCode: firstBusinessData.GoodsMovementCode || (zrfcid === 'SD11' ? '01' : '')
        };

        // 构建物料凭证行项目
        let items = [];
        
        if (zrfcid === 'MM02') {
            // MM02: 需要调用批次库存 API 查询批次，按数量分配
            items = await this.buildItemsWithBatchAllocation(businessDataList);
        } else if (zrfcid === 'SD11') {
            // SD11: 采购订单退货过账，移动类型固定 161，采购订单号取上一步 objkey
            items = await this.buildItemsForSD11(businessDataList, objkey);
        } else {
            // MM01: 使用硬编码批次 '2025'
            items = this.buildItemsWithFixedBatch(businessDataList);
        }

        if (items.length > 0) {
            // OData V2 Create-Deep 要求导航属性直接是数组，不要 results 包装
            header.to_MaterialDocumentItem = items;
        }

        return header;
    }

    /**
     * SD11 采购订单退货过账：移动类型固定 161（退货给供应商）
     * 采购订单号取上一步 objkey，先查采购订单所有行项目，再按物料匹配对应的采购订单行号
     */
    async buildItemsForSD11(businessDataList, objkey) {
        const purchaseOrder = String(objkey || '').trim();
        if (!purchaseOrder) {
            throw new Error('SD11 未获取到上一步采购订单号(objkey)，无法构建退货行项目');
        }

        // 查询采购订单所有行项目（只查一次，物料匹配在内存中进行）
        const poItems = await this.getPurchaseOrderItems(purchaseOrder);
        if (!poItems || poItems.length === 0) {
            throw new Error(`采购订单 ${purchaseOrder} 未查询到行项目，无法构建退货行项目`);
        }

        // 物料号归一化（去前导零），避免业务表与采购订单明细物料号前导零不一致
        const normalizeMaterial = (m) => String(m || '').trim().replace(/^0+/, '');

        const items = [];
        for (const businessData of businessDataList) {
            const material = businessData.Material || businessData.Product || '';
            if (!material) {
                continue;
            }

            // 按物料匹配采购订单行项目
            const matchedPoItem = poItems.find(poItem => normalizeMaterial(poItem.Material) === normalizeMaterial(material));
            if (!matchedPoItem) {
                throw new Error(`采购订单 ${purchaseOrder} 行项目中未找到物料 ${material}，无法确定采购订单行号`);
            }

            const itemText = businessData.SalesOrder && businessData.SalesOrderItem
                ? `${businessData.SalesOrder}-${businessData.SalesOrderItem}` : '';

            items.push({
                Material: material,
                Plant: matchedPoItem.Plant || '',
                StorageLocation: 'CD01',
                GoodsMovementType: '101',
                GoodsMovementRefDocType: 'B',
                QuantityInEntryUnit: businessData.RequestedQuantity || 0,
                Batch: '2025',
                PurchaseOrder: purchaseOrder,
                PurchaseOrderItem: matchedPoItem.PurchaseOrderItem
                    ? String(matchedPoItem.PurchaseOrderItem).padStart(5, '0') : '',
                MaterialDocumentItemText: itemText
            });
        }
        return items;
    }

    /**
     * 查询采购订单所有行项目（OData V4 api_purchaseorder_2）
     * @param {string} purchaseOrder - 采购订单号
     * @returns {Promise<Array>} 行项目数组（含 PurchaseOrderItem、Material 等）
     */
    async getPurchaseOrderItems(purchaseOrder) {
        const url = `/sap/opu/odata4/sap/api_purchaseorder_2/srvd_a2x/sap/purchaseorder/0001/PurchaseOrder/${purchaseOrder}/_PurchaseOrderItem`;
        console.log('[MaterialDocumentService.getPurchaseOrderItems] 查询采购订单行项目:', url);

        const result = await this.commonUtils.executeHttpRequestWithRetry(
            {
                destinationName: this.commonUtils.getDestinationName()
            },
            {
                method: 'GET',
                url: url,
                headers: {
                    'Accept': 'application/json',
                    'sap-language': 'ZH'
                },
                validateStatus: function (status) {
                    return true;
                }
            }
        );

        if (result.status < 200 || result.status >= 300) {
            const errorObj = result.data && result.data.error;
            const sapMessage = errorObj && errorObj.message
                ? (errorObj.message.value || errorObj.message)
                : '';
            throw new Error(`查询采购订单 ${purchaseOrder} 行项目失败 (${result.status})${sapMessage ? ': ' + sapMessage : ''}`);
        }

        const responseData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
        return (responseData && responseData.value) || [];
    }

    /**
     * MM01 使用硬编码批次
     */
    buildItemsWithFixedBatch(businessDataList) {
        const items = [];
        for (const businessData of businessDataList) {
            if (businessData.Material || businessData.Product) {
                const itemText = businessData.TransferOrder && businessData.TransferOrderItem 
                    ? `${businessData.TransferOrder}-${businessData.TransferOrderItem}` : '';

                const item = {
                    Material: businessData.Material || '',
                    Plant: businessData.Plant || '',
                    StorageLocation: businessData.StorageLocation || '',
                    IssuingOrReceivingStorageLoc: businessData.IssuingOrReceivingStorageLoc || '',
                    GoodsMovementType: businessData.GoodsMovementType || '',
                    QuantityInEntryUnit: businessData.QuantityInBaseUnit || 0,
                    Batch: '2025',
                    MaterialDocumentItemText: itemText
                };

                items.push(item);
            }
        }
        return items;
    }

    /**
     * MM02 查询批次库存并按数量分配批次
     */
    async buildItemsWithBatchAllocation(businessDataList) {
        console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - 开始执行');
        console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - businessDataList 长度:', businessDataList.length);
        console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - businessDataList:', JSON.stringify(businessDataList, null, 2));
        
        const items = [];

        // 按物料+工厂+库位分组查询
        const materialPlantStorageMap = new Map();
        for (const businessData of businessDataList) {
            if (businessData.Material && businessData.Plant) {
                const key = `${businessData.Material}-${businessData.Plant}-${businessData.StorageLocation || ''}`;
                if (!materialPlantStorageMap.has(key)) {
                    materialPlantStorageMap.set(key, {
                        Material: businessData.Material,
                        Plant: businessData.Plant,
                        StorageLocation: businessData.StorageLocation || ''
                    });
                }
            }
        }
        
        console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - materialPlantStorageMap:', JSON.stringify(Array.from(materialPlantStorageMap.values()), null, 2));

        // 批量查询批次库存
        const batchStockMap = await this.queryBatchStockForMaterials(Array.from(materialPlantStorageMap.values()));
       
        // 为每条业务数据分配批次
        for (const businessData of businessDataList) {
            if (!businessData.Material || !businessData.Plant) {
                continue;
            }

            const requiredQty = businessData.QuantityInBaseUnit || 0;
            const key = `${businessData.Material}-${businessData.Plant}-${businessData.StorageLocation || ''}`;
            const batchStocks = batchStockMap.get(key) || [];
            
            console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - 处理物料:', businessData.Material, '工厂:', businessData.Plant, '库位:', businessData.StorageLocation);
            console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - 需求数量:', requiredQty);
            console.log('[MaterialDocumentService] buildItemsWithBatchAllocation - 可用批次库存:', JSON.stringify(batchStocks, null, 2));

            // 按库存数量降序排序，优先使用库存多的批次
            const sortedStocks = [...batchStocks].sort((a, b) => (b.StockQty || 0) - (a.StockQty || 0));

            let remainingQty = requiredQty;
            let allocatedBatches = [];

            // 分配批次
            for (const stock of sortedStocks) {
                if (remainingQty <= 0) {
                    break;
                }

                const stockQty = stock.StockQty || 0;
                const allocateQty = Math.min(remainingQty, stockQty);

                if (allocateQty > 0) {
                    allocatedBatches.push({
                        Batch: stock.Batch || '',
                        Quantity: allocateQty
                    });
                    remainingQty -= allocateQty;
                }
            }

            // 查询不到可用批次 → 直接报错，不生成行项目
            if (allocatedBatches.length === 0) {
                throw new Error(`物料 ${businessData.Material} 在工厂 ${businessData.Plant} 库位 ${businessData.StorageLocation || ''} 未查询到可用批次库存，无法生成行项目`);
            }

            // 负库存场景：库存不足时，将剩余不足部分累加到第一个批次
            if (remainingQty > 0) {
                allocatedBatches[0].Quantity += remainingQty;
            }

            // 生成行项目（可能多条）
            const itemText = businessData.PIOrder && businessData.PIOrderItem
                ? `${businessData.PIOrder}-${businessData.PIOrderItem}` : '';

            for (const batchItem of allocatedBatches) {
                const item = {
                    Material: businessData.Material || '',
                    Plant: businessData.Plant || '',
                    StorageLocation: businessData.StorageLocation || '',
                    IssuingOrReceivingStorageLoc: businessData.IssuingOrReceivingStorageLoc || '',
                    GoodsMovementType: businessData.GoodsMovementType || '',
                    QuantityInEntryUnit: String(batchItem.Quantity),
                    UnloadingPointName: businessData.UnloadingPointName || '',
                    Batch: batchItem.Batch,
                    MaterialDocumentItemText: itemText
                };
                items.push(item);
            }
        }

        return items;
    }

    /**
     * 调用批次库存 API 查询多个物料的批次库存
     */
    async queryBatchStockForMaterials(materialPlantStorageList) {
        const batchStockMap = new Map();

        for (const { Material, Plant, StorageLocation } of materialPlantStorageList) {
            try {
                // 构建 $filter 参数
                const filter = `Material eq '${Material}' and Plant eq '${Plant}' and StorageLocation eq '${StorageLocation || ''}'`;
                // 必须加 $top 防止 SAP 返回几万条库存行导致 SDK/axios JSON.parse 阻塞 Node.js 事件循环
                const url = `/sap/opu/odata/sap/API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod?$filter=${encodeURIComponent(filter)}&$select=Material,Plant,Batch,StorageLocation,MatlWrhsStkQtyInMatlBaseUnit&$top=500`;
                
                console.log('[MaterialDocumentService] queryBatchStockForMaterials - 查询URL:', url);

                const result = await this.commonUtils.executeHttpRequestWithRetry(
                    {
                        destinationName: this.commonUtils.getDestinationName()
                    },
                    {
                        method: 'GET',
                        url: url,
                        headers: {
                            'Accept': 'application/json'
                        },
                        validateStatus: function (status) {
                            return status >= 200 && status < 300;
                        }
                    }
                );

                const stockData = result.data.d || result.data;
                const stocks = Array.isArray(stockData.results) ? stockData.results : [];

                // 过滤出有库存的批次
                const validStocks = stocks
                    .filter(stock => stock.Batch && (stock.MatlWrhsStkQtyInMatlBaseUnit || 0) > 0)
                    .map(stock => ({
                        Batch: stock.Batch,
                        StockQty: parseFloat(stock.MatlWrhsStkQtyInMatlBaseUnit) || 0,
                        StorageLocation: stock.StorageLocation
                    }));

                batchStockMap.set(`${Material}-${Plant}-${StorageLocation}`, validStocks);
            } catch (error) {
                console.error(`[MaterialDocumentService] 物料 ${Material} 工厂 ${Plant} 库位 ${StorageLocation || ''} 没有批次库存:`, error.message);
                batchStockMap.set(`${Material}-${Plant}-${StorageLocation}`, []);
            }
        }

        return batchStockMap;
    }
}

module.exports = MaterialDocumentService;