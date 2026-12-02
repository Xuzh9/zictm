const cds = require('@sap/cds');
const { SELECT } = cds.ql;
const CommonUtils = require('../handlers/CommonUtils');

class SupplierInvoiceCheckService {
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

            console.log('[SupplierInvoiceCheckService] 开始执行, zrfcid:', zrfcid, 'canum:', canum, 'zdfjy:', zdfjy);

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

            // 根据 zdfjy 和 canum 查找 MPTStepConfig 配置（TaxCode 等字段用）
            const mptStepConfig = await this.commonUtils.getMPTStepConfig(zdfjy, canum);

            // 构建采购发票报文（行项目参考物料凭证：按上一步 objkey 截取凭证号+年度，查明细后按物料匹配）
            const invoiceData = await this.buildInvoiceData(businessDataList, objkey, mptStepConfig);

            // 校验：没有行项目则不调用 API
            if (!invoiceData.to_SuplrInvcItemPurOrdRef || invoiceData.to_SuplrInvcItemPurOrdRef.length === 0) {
                return {
                    code: 'E',
                    message: '采购发票行项目为空，未调用校验 API',
                    objkey: ''
                };
            }

            // 获取 CSRF token（带 $top=1 限制返回量）
            const csrfResult = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'GET',
                    url: '/sap/opu/odata/sap/API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice?$top=1',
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

            const cookies = csrfResult.headers['set-cookie'] || [];
            const cookieString = cookies.map(cookie => cookie.split(';')[0]).join('; ');

            console.log('[SupplierInvoiceCheckService] 采购发票API调用请求JSON:', JSON.stringify(invoiceData, null, 2));

            const result = await this.commonUtils.executeHttpRequestWithRetry(
                {
                    destinationName: this.commonUtils.getDestinationName()
                },
                {
                    method: 'POST',
                    url: '/sap/opu/odata/sap/API_SUPPLIERINVOICE_PROCESS_SRV/A_SupplierInvoice',
                    data: invoiceData,
                    headers: {
                        'X-CSRF-Token': csrfResult.headers['x-csrf-token'],
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        'Cookie': cookieString,
                        'sap-language': 'ZH'
                    },
                    validateStatus: function (status) {
                        return true; // 接受所有状态码，以便查看详细的错误信息
                    }
                }
            );

            console.log('[SupplierInvoiceCheckService] 采购发票API状态码:', result.status);

            if (result.status >= 200 && result.status < 300) {
                const docData = result.data.d || result.data;
                const supplierInvoice = docData.SupplierInvoice || '';
                const fiscalYear = docData.FiscalYear || '';
                const objkeyResult = supplierInvoice && fiscalYear ? `${supplierInvoice}${fiscalYear}` : supplierInvoice;

                return {
                    code: 'S',
                    message: '采购发票校验成功',
                    objkey: objkeyResult
                };
            } else {
                return {
                    code: 'E',
                    message: this.extractErrorMessage(result.data, `API 调用失败: ${result.status}`),
                    objkey: ''
                };
            }
        } catch (error) {
            console.error('[SupplierInvoiceCheckService] 执行失败:', error);
            const errorMessage = error.response && error.response.data
                ? this.extractErrorMessage(error.response.data, error.message)
                : (error.message ? error.message.substring(0, 500) : '未知错误');
            return {
                code: 'E',
                message: errorMessage,
                objkey: ''
            };
        }
    }

    /**
     * 构建采购发票报文
     * 抬头取业务表第一行，行项目逐行生成
     * 行项目参考物料凭证：上一步 objkey 为物料凭证号(10位)+年度(4位)拼接，
     * 截取后查询物料凭证明细，再按物料匹配对应的物料凭证行
     */
    async buildInvoiceData(businessDataList, objkey, mptStepConfig) {
        const mainData = businessDataList[0] || {};

        // 截取物料凭证号 + 年度
        const matDocKey = String(objkey || '').trim();
        if (matDocKey.length < 14) {
            throw new Error(`上一步 objkey 不是有效的物料凭证号+年度拼接值: ${objkey}`);
        }
        const referenceDocument = matDocKey.slice(0, 10);
        const referenceDocumentFiscalYear = matDocKey.slice(10, 14);

        // 查询物料凭证明细（只查一次，物料匹配在内存中进行）
        const matDocItems = await this.getMaterialDocumentItems(referenceDocument, referenceDocumentFiscalYear);
        if (!matDocItems || matDocItems.length === 0) {
            throw new Error(`物料凭证 ${referenceDocument} 年度 ${referenceDocumentFiscalYear} 未查询到行项目`);
        }

        // 物料号归一化（去前导零），避免业务表与物料凭证明细物料号前导零不一致
        const normalizeMaterial = (m) => String(m || '').trim().replace(/^0+/, '');
        // 采购订单行号归一化（5 位前导零）
        const normalizePoItem = (v) => String(v || '').trim().padStart(5, '0');
        // 采购订单明细按订单号缓存，同一订单多行只查一次
        const poItemsCache = new Map();

        const items = [];
        let netTotal = 0;
        let index = 0;
        for (const item of businessDataList) {
            index++;

            // 按物料匹配物料凭证明细行，取物料凭证行号
            const material = item.Material || item.Product || '';
            const matchedItem = matDocItems.find(docItem => normalizeMaterial(docItem.Material) === normalizeMaterial(material));
            if (!matchedItem) {
                throw new Error(`物料凭证 ${referenceDocument} 年度 ${referenceDocumentFiscalYear} 行项目中未找到物料 ${material}`);
            }

            // 按 SalesOrder + SalesOrderItem 查 SDDocRel，取公司间采购订单号/行号
            const docRel = await this.getSDDocRel(item.SalesOrder, item.SalesOrderItem);
            if (!docRel || !docRel.InterCompanyPurchaseOrder) {
                throw new Error(`销售出库单 ${item.SalesOrder}-${item.SalesOrderItem} 未找到公司间采购订单（SDDocRel）`);
            }
            const purchaseOrder = docRel.InterCompanyPurchaseOrder;
            const purchaseOrderItem = docRel.InterCompanyPurchaseOrderItem || '';

            // 查询采购订单明细，按行号匹配，取行净价（NetAmount）和含税价（GrossAmount）
            if (!poItemsCache.has(purchaseOrder)) {
                poItemsCache.set(purchaseOrder, await this.getPurchaseOrderItems(purchaseOrder));
            }
            const poItems = poItemsCache.get(purchaseOrder);
            const matchedPoItem = (poItems || []).find(po => normalizePoItem(po.PurchaseOrderItem) === normalizePoItem(purchaseOrderItem));
            if (!matchedPoItem) {
                throw new Error(`采购订单 ${purchaseOrder} 未找到行项目 ${purchaseOrderItem}`);
            }

            // 净价汇总，最后按配置税率换算含税总额
            netTotal += parseFloat(matchedPoItem.NetAmount ?? 0) || 0;

            items.push({
                SupplierInvoiceItem: String(index).padStart(5, '0'),
                PurchaseOrder: purchaseOrder,
                PurchaseOrderItem: purchaseOrderItem,
                DocumentCurrency: item.TransactionCurrency || mainData.TransactionCurrency || '',
                QuantityInPurchaseOrderUnit: item.RequestedQuantity !== undefined && item.RequestedQuantity !== null
                    ? String(item.RequestedQuantity) : '',
                PurchaseOrderQuantityUnit: matchedPoItem.PurchaseOrderQuantityUnit || '',
                SupplierInvoiceItemAmount: matchedPoItem.NetAmount !== undefined && matchedPoItem.NetAmount !== null
                    ? String(matchedPoItem.NetAmount) : '',
                TaxCode: mptStepConfig?.mwskz || "",
                ReferenceDocument: referenceDocument,
                ReferenceDocumentFiscalYear: referenceDocumentFiscalYear,
                ReferenceDocumentItem: matchedItem.MaterialDocumentItem || ''
            });
        }

        const header = {
            CompanyCode: mptStepConfig?.bukrs || '',
            DocumentDate: this.formatDate(mainData.DeliveryDate),
            PostingDate: this.formatDate(mainData.DeliveryDate),
            SupplierInvoiceIDByInvcgParty: mainData.SalesOrder || '',
            InvoicingParty: '1020',
            DocumentCurrency: mainData.TransactionCurrency || '',
            // 发票总额 = 净价汇总 × (1 + 配置税率 zsl / 100)
            InvoiceGrossAmount: (netTotal * (1 + (parseFloat(mptStepConfig?.zsl) || 0) / 100)).toFixed(2),
            TaxIsCalculatedAutomatically: true,
            SupplierInvoiceIsCreditMemo: 'X',
            SupplierInvoiceStatus: '',
            TaxDeterminationDate: this.formatDate(mainData.DeliveryDate)
        };

        if (items.length > 0) {
            // OData V2 Create-Deep 要求导航属性直接是数组，不要 results 包装
            header.to_SuplrInvcItemPurOrdRef = items;
        }

        return header;
    }

    /**
     * 按销售出库单号+行号查询 SDDocRel，取公司间采购订单号/行号
     */
    async getSDDocRel(salesOrder, salesOrderItem) {
        const SDDocRel = cds.entities['com.sap.zictm.SDDocRel'];
        return await cds.run(
            SELECT.one.from(SDDocRel)
                .columns(['InterCompanyPurchaseOrder', 'InterCompanyPurchaseOrderItem'])
                .where({ SalesOrder: salesOrder, SalesOrderItem: salesOrderItem })
        );
    }

    /**
     * 查询采购订单所有行项目（OData V4 api_purchaseorder_2）
     * @param {string} purchaseOrder - 采购订单号
     * @returns {Promise<Array>} 行项目数组（含 PurchaseOrderItem、NetAmount、GrossAmount 等）
     */
    async getPurchaseOrderItems(purchaseOrder) {
        const url = `/sap/opu/odata4/sap/api_purchaseorder_2/srvd_a2x/sap/purchaseorder/0001/PurchaseOrder/${purchaseOrder}/_PurchaseOrderItem`;
        console.log('[SupplierInvoiceCheckService.getPurchaseOrderItems] 查询采购订单行项目:', url);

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
            throw new Error(`查询采购订单 ${purchaseOrder} 行项目失败: ${this.extractErrorMessage(result.data, String(result.status))}`);
        }

        const responseData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
        return (responseData && responseData.value) || [];
    }

    /**
     * 查询物料凭证所有行项目（OData V2）
     * @param {string} materialDocument - 物料凭证号
     * @param {string} materialDocumentYear - 物料凭证年度
     * @returns {Promise<Array>} 行项目数组（含 MaterialDocumentItem、Material 等）
     */
    async getMaterialDocumentItems(materialDocument, materialDocumentYear) {
        const filter = encodeURIComponent(`MaterialDocument eq '${materialDocument}' and MaterialDocumentYear eq '${materialDocumentYear}'`);
        const url = `/sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/A_MaterialDocumentItem?$filter=${filter}`;
        console.log('[SupplierInvoiceCheckService.getMaterialDocumentItems] 查询物料凭证行项目:', url);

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
            throw new Error(`查询物料凭证 ${materialDocument} 年度 ${materialDocumentYear} 行项目失败: ${this.extractErrorMessage(result.data, String(result.status))}`);
        }

        const responseData = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
        return (responseData && responseData.d && responseData.d.results) || [];
    }

    /**
     * 日期格式化为 SAP OData V2 接受的格式：YYYY-MM-DDT00:00:00
     */
    formatDate(value) {
        if (!value) {
            return '';
        }
        if (value instanceof Date) {
            return value.toISOString().slice(0, 10) + 'T00:00:00';
        }
        const str = String(value);
        // 已带时间部分则直接返回，仅日期则补 T00:00:00
        if (str.includes('T')) {
            return str;
        }
        return str.slice(0, 10) + 'T00:00:00';
    }

    /**
     * 从 SAP OData 响应中提取原始错误消息（主消息 + errordetails）
     */
    extractErrorMessage(data, fallback) {
        let errorMessage = fallback || '未知错误';
        const errorObj = data && (data.error || data);
        if (errorObj) {
            const errorMessages = [];
            if (errorObj.message && errorObj.message.value) {
                errorMessages.push(errorObj.message.value);
            } else if (errorObj.message) {
                errorMessages.push(errorObj.message);
            }
            const errorDetails = errorObj.errordetails || (errorObj.innererror && errorObj.innererror.errordetails);
            if (errorDetails && Array.isArray(errorDetails)) {
                for (const detail of errorDetails) {
                    if (detail.message) {
                        errorMessages.push(detail.message);
                    }
                }
            }
            if (errorMessages.length > 0) {
                errorMessage = errorMessages.join('; ');
            }
            if (errorObj.code) {
                errorMessage = `${errorMessage} (${errorObj.code})`;
            }
        }
        return errorMessage.substring(0, 500);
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
            console.error('[SupplierInvoiceCheckService] 读取业务数据失败:', error);
            return {
                code: 'E',
                message: `读取业务数据失败: ${error.message}`,
                businessData: []
            };
        }
    }
}

module.exports = SupplierInvoiceCheckService;
