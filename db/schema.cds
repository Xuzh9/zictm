namespace com.sap.zictm;

type PriceDirection : String(1) enum {
    COST_FORWARD  @title: '成本正向' = 'A';
    PRICE_REVERSE @title: '销售价格逆向' = 'B';
};

type paymentType : String(2) enum {
    Income  @title: '收入' = '01';
    Expense @title: '支出' = '02';
};

// 业务流程配置表
entity ProcessConfig {
    key zrfcid     : String(10) @title: '业务流程ID';      // 业务流程ID
    description    : String(50) @title: '业务流程描述';      // 业务流程描述
    businessTable1 : String(50) @title: '业务表名1';      // 业务表名1
    businessTable2 : String(50) @title: '业务表名2';      // 业务表名2
    businessTable3 : String(50) @title: '业务表名3';      // 业务表名3
    isAsync        : Boolean @title: '是否异步';         // 是否异步
    // 与 StepConfig 的组合关系（一对多，行表）
    steps : Composition of many StepConfig 
        on steps.process.zrfcid = $self.zrfcid;
}
// 步骤配置表（ProcessConfig的行表）
entity StepConfig {
    // 关联到父实体
    process        : Association to ProcessConfig;
    // 组合主键
    key zrfcid     : String(10) @title: '业务流程ID';      // 业务流程ID（外键引用）
    key canum      : Integer @title: '步骤编号';         // 步骤编号（如10、20、30）
    // 业务字段
    description    : String(50) @title: '步骤描述';      // 步骤描述
    serviceName    : String(100) @title: '服务文件名';     // 服务文件名
    objtype        : String(5) @title: '对象类型';       // 对象类型
    readsteps      : String(10) @title: '读取步骤编号';      // 读取步骤编号（如10、20、30）
}

// 接口入参日志表
entity ApiInputLog {
    key id         : UUID @title: 'ID';                // ID
    inputData      : LargeString @title: '入参数据';    // 入参数据，JSON格式
    code           : String(2) @title: '消息状态';      // 消息状态(S成功/E失败)
    message        : String(1000) @title: '消息文本';    // 消息文本
    executionAt    : Timestamp @title: '执行时间';      // 执行时间
}

// 接口入参与多步日志关系表
entity ApiMultistepREL {
    key id         : UUID @title: 'ID';                // ID
    key zrfc_logid : UUID @title: '多步ID';           // 多步ID

}
//多步执行日志抬头表
entity MultistepHeadLog {
    key zrfc_logid      : UUID @title: '多步ID';           // 多步ID
    id                  : UUID @title: 'ID';                // ID
    zrfcid              : String(10) @title: '业务流程ID';     // 业务流程ID
    zdfjy               : String(10) @title: '多方交易类型';     // 多方交易类型
    code                : String(2) @title: '消息状态';      // 消息状态(S成功/E失败)
    message             : String(5000) @title: '消息文本';    // 消息文本
    executionAt         : Timestamp @title: '执行时间';      // 执行时间
    lastExecutionAt     : Timestamp @title: '最新执行时间';      // 最新执行时间
     // 与 MultistepLog 的组合关系（一对多，行表）
    items : Composition of many MultistepLog
        on items.head.zrfc_logid = $self.zrfc_logid;
}

// 多步执行日志表
entity MultistepLog {
    // 关联到父实体
    head                : Association to MultistepHeadLog; 
    key zrfc_logid      : UUID @title: '多步ID';           // 多步ID
    key canum           : Integer @title: '步骤编号';     // 步骤编号（如10、20、30）
    zrfcid              : String(10) @title: '业务流程ID';     // 业务流程ID
    description         : String(50) @title: '步骤描述';      // 步骤描述
    code                : String(2) @title: '消息状态';      // 消息状态(S成功/E失败)
    message             : String(5000) @title: '消息文本';    // 消息文本
    objtype             : String(5) @title: '对象类型';      // 对象类型
    objkey              : String(200) @title: '对象号';     // 对象号
    executionAt         : Timestamp @title: '执行时间';      // 执行时间
    executionTime       : Decimal(10,2) @title: '运行时间(秒)';  // 运行时间(秒)
    lastExecutionAt     : Timestamp @title: '最新执行时间';      // 最新执行时间
    lastExecutionTime   : Decimal(10,2) @title: '最新运行时间(秒)';  // 最新运行时间(秒)
}

// 多方交易类型配置表
entity MPTTypeConfig {
    key zdfjy      : String(10) @title: '多方交易类型ID';     // 多方交易类型ID
    description    : String(50) @title: '多方交易类型描述';     // 多方交易类型描述
    zrfcid         : String(10) @title: '业务流程ID';     // 业务流程ID
    zxsf           : String(4) @title: '销售方';      // 销售方(公司代码)
    zfcf           : String(4) @title: '发出方';      // 发出方(公司代码)
    system         : String(10) @title: '系统';      // 系统
    // 与 MPTStepConfig 的组合关系（一对多，行表）
    steps : Composition of many MPTStepConfig
        on steps.mptType.zdfjy = $self.zdfjy;
}

// 多方交易步骤配置表（MPTTypeConfig的行表）
entity MPTStepConfig {
    // 主键继承自父实体
    mptType        : Association to MPTTypeConfig;  // 父实体关联
    key zdfjy      : String(10) @title: '多方交易类型ID';     // 多方交易类型ID
    key canum      : Integer @title: '步骤编号';        // 步骤编号（如10、20、30）
    bukrs          : String(4) @title: '公司代码';      // 公司代码
    vkorg          : String(4) @title: '销售组织';      // 销售组织
    vtweg          : String(2) @title: '分销渠道';      // 分销渠道
    kunnr          : String(10) @title: '客户';        // 客户
    werks          : String(4) @title: '发货工厂';      // 发货工厂
    lgort          : String(4) @title: '发货库存地点';  // 发货库存地点
    lifnr          : String(10) @title: '供应商';     // 供应商
    ekorg          : String(4) @title: '采购组织';      // 采购组织
    ekgrp          : String(4) @title: '采购组';      // 采购组
    umwrk          : String(4) @title: '收货工厂';      // 收货工厂
    umlgo          : String(4) @title: '收货库存地点';      // 收货库存地点
    taxFreightAmt  : Decimal(13,2) @title: '关税运费价格';  // 关税运费价格
    zjgbl          : Decimal(10,2) @title: '价格比例(%)';  // 价格比例(%)
    mwskz          : String(3) @title: '税码';      // 税码
    zsl            : Decimal(10,2) @title: '税率';  // 税率
    zjgfx          : PriceDirection @title: '价格方向';
}

//调拨单
entity Transfer {
    key TransferOrder            : String(16) @title: '调拨单';         // 调拨单
    key TransferOrderItem        : String(6) @title: '调拨单行项目';          // 调拨单行项目
    PostingDate                  : Date @title: '过账日期';               // 过账日期
    GoodsMovementCode            : String(3) @title: '移动类型代码';          // 移动类型代码
    Customer                     : String(20) @title: '客户';         // 客户
    Material                     : String(40) @title: '物料编号';         // 物料编号
    Plant                        : String(4) @title: '发出工厂';          // 发出工厂
    StorageLocation              : String(4) @title: '库存地点';          // 库存地点
    GoodsMovementType            : String(3) @title: '移动类型' ;         // 移动类型
    QuantityInBaseUnit           : Decimal(13,3) @title: '数量';      // 数量
    IssuingOrReceivingStorageLoc : String(4) @title: '收货/发货库存地点';          // 收货/发货库存地点
    zrfcid                       : String(10) @title: '业务流程ID';         // 业务流程ID
    zrfc_logid                   : UUID @title: '多步ID';               // 多步ID
}

//销售出库单
entity OutboundDelivery{
    key SalesOrder           : String(16) @title: '销售出库单号';         // 销售出库单号
    key SalesOrderItem       : String(6) @title: '销售出库单行号';          // 销售出库单行号
    SalesOrganization        : String(4) @title: '销售组织';          // 销售组织
    SalesOrderType           : String(4) @title: '销售订单类型';          // 销售订单类型
    SalesOrderDate           : Date @title: '订单日期';               // 订单日期
    Customer                 : String(10) @title: '客户';         // 客户
    SalesOffice              : String(4) @title: '销售部门';          // 销售部门
    TransactionCurrency      : String(3) @title: '币别';          // 币别
    Country                  : String(3) @title: '国家';          // 国家
    Product                  : String(40) @title: '物料编码';         // 物料编码
    SalesOrderItemType       : String(5) @title: '行项目类别';          // 行项目类别
    NetAmount                : Decimal(13,3) @title: '总金额';      // 总金额
    RequestedQuantity        : Decimal(13,3) @title: '总数量';      // 总数量
    RequestedQuantityUnit    : String(3) @title: '单位';            // 单位
    ItemTransactionCurrency  : String(3) @title: '行项目币别';          // 行项目币别
    ReceivingPlant           : String(4) @title: '库存组织';          // 库存组织
    ReceivingStorageLocation : String(4) @title: '库存地点';          // 库存地点
    DeliveryDate             : Date @title: '发货日期';               // 发货日期
    PurchasePrice            : Decimal(15,2) @title: '采购单价';      // 采购单价
    calcPrice                : Decimal(15,2) @title: '计算单价';      // 计算单价
    zrfcid                   : String(10) @title: '业务流程ID';         // 业务流程ID
    zrfc_logid               : UUID @title: '多步ID';               // 多步ID
    zdfjy                    : String(10) @title: '多方交易类型ID';     // 多方交易类型ID
}

//收付款单
entity PaymentReceipt {
    key paymentReceiptNo        : String(16) @title: '单据编号';     // 单据编号  
    key paymentReceiptNoItem    : String(6) @title: '单据行号';      // 单据行号    
    settlementOrganization      : String(4) @title: '结算组织';      // 结算组织
    salesOrganization           : String(4) @title: '销售组织';      // 销售组织
    procurementOrganization     : String(4) @title: '采购组织';      // 采购组织
    receivingOrganization       : String(32) @title: '收付款组织';     // 收付款组织
    expenseResponsibleDepartment: String(10) @title: '成本中心';     // 成本中心
    currency                    : String(3) @title: '币别' ;        // 币别        
    businessDate                : Date @title: '业务日期';           // 业务日期
    documentType                : String(20) @title: '单据类型';     // 单据类型
    businessType                : String(20) @title: '业务类型';     // 业务类型
    remark                      : String(50) @title: '抬头备注';        // 抬头备注
    settlementMethod            : String(20) @title: '结算方式';     // 结算方式
    paymentPurpose              : String(50) @title: '收付款用途';     // 收付款用途
    receivingUnitType           : String(10) @title: '收付款单位类型';     // 收付款单位类型
    receivingUnit               : String(32) @title: '收付款单位';     // 收付款单位
    receivableAmount            : Decimal(15,2) @title: '应收金额';  // 应收金额  
    taxRate                     : Decimal(5,2) @title: '税率';       // 税率      
    ourBankAccount              : String(50) @title: '我方银行账号';     // 我方银行账号
    generalLedgerAccountCash    : String(20) @title: '总账科目（资金科目）';     // 总账科目（资金科目）
    generalLedgerAccountNonCash : String(20) @title: '总账科目（非资金科目）' ;    // 总账科目（非资金科目）
    MajorExpenseCategory        : String(100) @title: '费用大类';    // 费用大类
    expenseItem                 : String(40) @title: '费用项目';     // 费用项目     
    itemRemark                  : String(50) @title: '明细备注';     // 明细备注   
    documentName                : String(10) @title: '单据名称';     // 单据名称
    incomeExpenseType           : paymentType @title: '收支类型';    // 收支类型
    financialTransactionType    : String(3) @title: '金融交易类型';     // 金融交易类型
    AccountingDocument          : String(20) @title: '会计凭证号';     // 会计凭证号
    zrfcid                      : String(10) @title: '业务流程ID';     // 业务流程ID
    zrfc_logid                  : UUID @title: '多步ID';           // 多步ID
}

//数帝单据关系表
entity SDDocRel {
    key SalesOrder                   : String(16) @title: '销售出库单号';         // 销售出库单号
    key SalesOrderItem               : String(6) @title: '销售出库单行号';        // 销售出库单行号
    ExternalSalesOrder               : String(10) @title: '对外销售订单号';       // 对外销售订单号
    ExternalSalesOrderItem           : String(6) @title: '对外销售订单行号';      // 对外销售订单行号
    InterCompanyPurchaseOrder        : String(10) @title: '公司间采购订单号';     // 公司间采购订单号
    InterCompanyPurchaseOrderItem    : String(5) @title: '公司间采购订单行号';    // 公司间采购订单行号
    InterCompanySalesOrder           : String(10) @title: '公司间销售订单号';     // 公司间销售订单号
    InterCompanySalesOrderItem       : String(5) @title: '公司间销售订单行号';    // 公司间销售订单行号
    InterCompanyOutboundDelivery     : String(10) @title: '公司间外向交货单号';   // 公司间外向交货单号
    InterCompanyOutboundDeliveryItem : String(6) @title: '公司间外向交货单行号';  // 公司间外向交货单行号
    InterCompanyInboundDelivery      : String(10) @title: '公司间内向交货单号';   // 公司间内向交货单号
    InterCompanyInboundDeliveryItem  : String(6) @title: '公司间内向交货单行号';  // 公司间内向交货单行号
    ExternalOutboundDelivery         : String(10) @title: '对外外向交货单号';    // 对外外向交货单号
    ExternalOutboundDeliveryItem     : String(6) @title: '对外外向交货单行号';   // 对外外向交货单行号
    zrfcid                           : String(10) @title: '业务流程ID';         // 业务流程ID
    zrfc_logid                       : UUID @title: '多步ID';                   // 多步ID
}

//销售订单创建表
entity SalesOrderCreate {
    key PIOrder                   : String(16) @title: 'PI单号';    // PI单号
    key PIOrderItem               : String(6) @title: 'PI单行号';     // PI单行号
    SalesOrderType                : String(4) @title: '销售订单类型';     // 销售订单类型
    SalesOrganization             : String(4) @title: '销售组织';     // 销售组织
    DistributionChannel           : String(2) @title: '分销渠道';     // 分销渠道
    OrganizationDivision          : String(2) @title: '产品组';     // 产品组
    SalesOffice                   : String(10) @title: '销售办事处';    // 销售办事处
    SalesGroup                    : String(10) @title: '销售组';    // 销售组
    SalesDistrict                 : String(10) @title: '售达方';    // 售达方
    PurchaseOrderByCustomer       : String(40) @title: '客户参考编号';    // 客户参考编号
    CustomerPurchaseOrderDate     : Date @title: '客户参考日期';          // 客户参考日期
    TransactionCurrency           : String(3) @title: '凭证币别';     // 凭证币别
    SDDocumentReason              : String(4) @title: '订单原因';     // 订单原因
    RequestedDeliveryDate         : Date @title: '请求交货日期';          // 请求交货日期
    CustomerAccountAssignmentGroup: String(4) @title: '客户账户分配组';     // 客户账户分配组
    IncotermsClassification       : String(10) @title: '国际贸易条款';    // 国际贸易条款
    IncotermsLocation1            : String(40) @title: '国贸条款位置1';    // 国贸条款位置1
    CustomerTaxClassification1    : String(4) @title: '客户税分类';     // 客户税分类
    CustomerPaymentTerms          : String(8) @title: '付款条件';     // 付款条件
    Remark                        : String(2000) @title: '销售订单抬头文本备注';   // 销售订单抬头文本备注
    YY1_FD_XMYQ                   : String(2) @title: '箱唛要求';     // 箱唛要求
    YY1_FD_DBFS                   : String(2) @title: '打包方式';     // 打包方式
    YY1_FD_FHYQ                   : String(2) @title: '发货要求';     // 发货要求
    YY1_FD_FKG                    : String(3) @title: '付款国';     // 付款国
    YY1_FD_JSFS                   : String(4) @title: '结算方式';     // 结算方式
    YY1_FD_PT                     : String(20) @title: '平台';    // 平台
    YY1_FD_SFBG                   : String(2) @title: '是否报关';     // 是否报关
    YY1_FD_SFHD                   : String(2) @title: '是否回单';     // 是否回单
    YY1_FD_TMBQ                   : String(2) @title: '条码标签' ;    // 条码标签
    YY1_FD_YDG                    : String(3) @title: '运抵国';     // 运抵国
    YY1_FD_YSFS                   : String(2) @title: '运输方式';     // 运输方式
    YY1_FD_ZTMWZ                  : String(2) @title: '粘贴美文纸';     // 粘贴美文纸
    YY1_FD_ZH                     : String(20) @title: '账户(下单店铺)';    // 账户(下单店铺)
    YY1_FD_ZDFJY                  : String(10) @title: '多方交易ID';    // 多方交易ID
    YY1_FD_SPLLHH                 : String(20) @title: '审批联络函号';    // 审批联络函号
    YY1_FD_SHDZ                   : String(255) @title: '收货地址';   // 收货地址
    YY1_FD_DDBZ                   : String(255) @title: '订单备注';   // 订单备注
    YY1_FD_XMZL                   : String(2) @title: '箱唛资料';     // 箱唛资料
    SalesOrderItemCategory        : String(4) @title: '销售订单项目类别';     // 销售订单项目类别
    Material                      : String(40) @title: '物料号';    // 物料号
    MaterialByCustomer            : String(40) @title: '客户物料编号';    // 客户物料编号
    RequestedQuantity             : Decimal(13,3) @title: '数量'; // 数量
    RequestedQuantityUnit         : String(3) @title: '单位';     // 单位
    ProductionPlant               : String(4) @title: '工厂';     // 工厂
    StorageLocation               : String(4) @title: '库存地点';          // 库存地点
    ItemRemark                    : String(2000) @title: '销售订单行项目文本备注';   // 销售订单行项目文本备注
    PurchaseOrderByShipToParty    : String(6) @title: '客户采购订单行项目';     // 客户采购订单行项目
    ProductTaxClassification1     : String(4) @title: '产品税分类';     // 产品税分类
    SalesDocumentRjcnReason       : String(4) @title: '销售订单拒绝原因';     // 销售订单拒绝原因
    YY1_FD_FNSKU                  : String(60) @title: 'FNSKU/快递袋编码';    // FNSKU/快递袋编码
    YY1_FD_SKU                    : String(30) @title: '客户SKU';    // 客户SKU 
    YY1_FD_DZKB                   : String(2) @title: '定制卡板';    // 定制卡板
    YY1_FD_KHHTH                  : String(40) @title: '客户合同号';    // 客户合同号
    PurchasePrice                 : Decimal(15,2) @title: '采购单价'; // 采购单价
    calcPrice                     : Decimal(15,2) @title: '计算单价'; // 计算单价
    NetPriceQuantity              : Integer  @title: '价格单位'; // 价格单位 add by zengcf 20260929
    ZB01_Value                    : Decimal(15,2) @title: 'ZB01价格'; // ZB01价格
    ZB01_CurrencyCode             : String(3) @title: 'ZB01价格单位';     // ZB01价格单位
    ZB01_UnitOfMeasure            : Integer @title: 'ZB01数量单位';       // ZB01数量单位
    ZB02_Value                    : Decimal(15,2) @title: 'ZB02价格'; // ZB02价格
    ZB02_CurrencyCode             : String(3) @title: 'ZB02价格单位';     // ZB02价格单位
    ZB02_UnitOfMeasure            : Integer @title: 'ZB02数量单位';       // ZB02数量单位
    ZB03_Value                    : Decimal(15,2) @title: 'ZB03价格'; // ZB03价格
    ZB03_CurrencyCode             : String(3) @title: 'ZB03价格单位';     // ZB03价格单位
    ZB03_UnitOfMeasure            : Integer @title: 'ZB03数量单位';       // ZB03数量单位
    ZB04_Value                    : Decimal(15,2) @title: 'ZB04价格'; // ZB04价格
    ZB04_CurrencyCode             : String(3) @title: 'ZB04价格单位';     // ZB04价格单位
    ZB04_UnitOfMeasure            : Integer @title: 'ZB04数量单位';       // ZB04数量单位
    ZC01_Value                    : Decimal(15,2) @title: 'ZC01价格'; // ZC01价格
    ZC01_CurrencyCode             : String(3) @title: 'ZC01价格单位';     // ZC01价格单位
    ZC01_UnitOfMeasure            : Integer @title: 'ZC01数量单位';       // ZC01数量单位
    ZC02_Value                    : Decimal(15,2) @title: 'ZC02价格'; // ZC02价格
    ZC02_CurrencyCode             : String(3) @title: 'ZC02价格单位';     // ZC02价格单位
    ZC02_UnitOfMeasure            : Integer @title: 'ZC02数量单位';       // ZC02数量单位
    ZP00_Value                    : Decimal(15,2) @title: 'ZP00价格'; // ZP00价格
    ZP00_CurrencyCode             : String(3) @title: 'ZP00价格单位';     // ZP00价格单位
    ZP00_UnitOfMeasure            : Integer @title: 'ZP00数量单位';       // ZP00数量单位
    PartnerFunction               : String(5) @title: '合作伙伴功能';     // 合作伙伴功能
    Customer                      : String(10) @title: '合作伙伴编号';    // 合作伙伴编号
    ProductionStartDate           : Date @title: '生产开始日期';          // 生产开始日期
    ConfirmedDeliveryDate         : Date @title: '交货日期';          // 交货日期
    ScheduleLineOrderQuantity     : Decimal(15,3) @title: '订单确认数量'; // 订单确认数量
    zrfcid                        : String(10) @title: '业务流程ID';    // 业务流程ID
    zrfc_logid                    : UUID @title: '多步ID';          // 多步ID9
    zdfjy                         : String(10) @title: '多方交易类型ID';     // 多方交易类型ID
}

// 销售订单修改表
entity SalesOrderChange {
    key PIOrder                   : String(16) @title: 'PI单号';    // PI单号
    key PIOrderItem               : String(6) @title: 'PI单行号';     // PI单行号
    SalesOrderItemCategory        : String(4) @title: '销售订单项目类别';      // 销售订单项目类别
    Material                      : String(40) @title: '物料号';     // 物料号
    MaterialByCustomer            : String(40) @title: '客户物料编号';     // 客户物料编号
    RequestedQuantity             : Decimal(15,3) @title: '数量';  // 数量
    RequestedQuantityUnit         : String(3) @title: '单位';      // 单位
    ProductionPlant               : String(4) @title: '工厂';      // 工厂
    StorageLocation               : String(4) @title: '库存地点';          // 库存地点
    PurchasePrice                 : Decimal(15,2) @title: '采购单价'; // 采购单价
    calcPrice                     : Decimal(15,2) @title: '计算单价'; // 计算单价
    ZB01_Value                    : Decimal(15,2) @title: 'ZB01价格';  // ZB01价格
    ZB01_CurrencyCode             : String(3) @title: 'ZB01价格单位';      // ZB01价格单位
    ZB01_UnitOfMeasure            : Integer @title: 'ZB01数量单位';        // ZB01数量单位
    ZB02_Value                    : Decimal(15,2) @title: 'ZB02价格';  // ZB02价格
    ZB02_CurrencyCode             : String(3) @title: 'ZB02价格单位';      // ZB02价格单位
    ZB02_UnitOfMeasure            : Integer @title: 'ZB02数量单位';        // ZB02数量单位
    ZB03_Value                    : Decimal(15,2) @title: 'ZB03价格';  // ZB03价格
    ZB03_CurrencyCode             : String(3) @title: 'ZB03价格单位';      // ZB03价格单位
    ZB03_UnitOfMeasure            : Integer @title: 'ZB03数量单位';        // ZB03数量单位
    ZB04_Value                    : Decimal(15,2) @title: 'ZB04价格';  // ZB04价格
    ZB04_CurrencyCode             : String(3) @title: 'ZB04价格单位';      // ZB04价格单位
    ZB04_UnitOfMeasure            : Integer @title: 'ZB04数量单位';        // ZB04数量单位
    ZC01_Value                    : Decimal(15,2) @title: 'ZC01价格';  // ZC01价格
    ZC01_CurrencyCode             : String(3) @title: 'ZC01价格单位';      // ZC01价格单位
    ZC01_UnitOfMeasure            : Integer @title: 'ZC01数量单位';        // ZC01数量单位
    ZC02_Value                    : Decimal(15,2) @title: 'ZC02价格';  // ZC02价格
    ZC02_CurrencyCode             : String(3) @title: 'ZC02价格单位';      // ZC02价格单位
    ZC02_UnitOfMeasure            : Integer @title: 'ZC02数量单位';        // ZC02数量单位
    ZP00_Value                    : Decimal(15,2) @title: 'ZP00价格';  // ZP00价格
    ZP00_CurrencyCode             : String(3) @title: 'ZP00价格单位';      // ZP00价格单位
    ZP00_UnitOfMeasure            : Integer @title: 'ZP00数量单位';        // ZP00数量单位
    YY1_FD_FNSKU                  : String(60) @title: 'FNSKU/快递袋编码';     // FNSKU/快递袋编码
    YY1_FD_SKU                    : String(30) @title: '客户SKU';     // 客户SKU
    YY1_FD_DZKB                   : String(2) @title: '定制卡板';    // 定制卡板
    ProductionStartDate           : Date @title: '生产开始日期';          // 生产开始日期
    ConfirmedDeliveryDate         : Date @title: '交货日期';           // 交货日期
    ScheduleLineOrderQuantity     : Decimal(13,3) @title: '订单确认数量';  // 订单确认数量
    SalesDocumentRjcnReason       : String(4) @title: '销售订单拒绝原因';      // 销售订单拒绝原因
    zrfcid                        : String(10) @title: '业务流程ID';     // 业务流程ID
    zrfc_logid                    : UUID @title: '多步ID';           // 多步ID
    zdfjy                         : String(10) @title: '多方交易类型ID';     // 多方交易类型ID
}

//交货单表
entity DeliveryActualInfo {
    key DeliveryDocument      : String(16) @title: '交货单号';      // 交货单号
    key DeliveryDocumentItem  : String(6) @title: '交货单行号';       // 交货单行号
    ActualGoodsMovementDate   : Date @title: '实际发货日期';            // 实际发货日期
    YY1_FD_SPZT               : String(2) @title: '财务审批状态';       // 财务审批状态
    Material                  : String(40) @title: '物料编码';      // 物料编码
    StorageLocation           : String(4) @title: '实际发货库位';       // 实际发货库位
    ActualDeliveryQuantity    : Decimal(13,3) @title: '实际发货数量';   // 实际发货数量
    DeliveryQuantityUnit      : String(3) @title: '实际发货数量单位';      // 实际发货数量单位
    Batch                     : String(10) @title: '实际批次';      // 实际批次
    ParentItem                : String(6) @title: '上层行项目号';       // 上层行项目号
    RefDocNo                  : String(10) @title: '参考单号';      // 参考单号
    RefDocItem                : String(6) @title: '参考行项目号';       // 参考行项目号
    zrfcid                    : String(10) @title: '业务流程ID';      // 业务流程ID
    zrfc_logid                : UUID @title: '多步ID';            // 多步ID
}

//调拨单
entity PITransfer {
    key PIOrder                  : String(16) @title: 'PI单号';      // PI单号
    key PIOrderItem              : String(6) @title: 'PI单行号';     // PI单行号
    key ID                       : String(16) @title: 'ID';         // ID
    PostingDate                  : Date @title: '过账日期';               // 过账日期
    GoodsMovementCode            : String(3) @title: '移动类型代码';          // 移动类型代码
    Material                     : String(40) @title: '物料编号';         // 物料编号
    Plant                        : String(4) @title: '发出工厂';          // 发出工厂
    StorageLocation              : String(4) @title: '库存地点';          // 库存地点
    GoodsMovementType            : String(3) @title: '移动类型' ;         // 移动类型
    QuantityInBaseUnit           : Decimal(13,3) @title: '数量';      // 数量
    IssuingOrReceivingStorageLoc : String(4) @title: '收货/发货库存地点';          // 收货/发货库存地点
    UnloadingPointName           : String(25) @title: '卸货点';     // 卸货点
    zrfcid                       : String(10) @title: '业务流程ID';         // 业务流程ID
    zrfc_logid                   : UUID @title: '多步ID';               // 多步ID
}

//PI销售订单关系表
entity PISalesOrderRel {
  key PIOrder                   : String(16) @title: 'PI单号';    // PI单号
  key PIOrderItem               : String(6) @title: 'PI单行号';     // PI单行号
      zrfc_logid                : UUID @title: '多步ID';           // 多步ID
      SalesOrder                : String(10) @title: '对外销售订单号';    // 对外销售订单号
      SalesOrderItem            : String(6) @title: '对外销售订单行号';     // 对外销售订单行号
      PurchaseOrder1            : String(10) @title: '采购订单号1';    // 采购订单号1
      PurchaseOrderItem1        : String(6) @title: '采购订单行号1';     // 采购订单行号1
      SalesOrder1               : String(10) @title: '销售订单号1';    // 销售订单号1
      SalesOrderItem1           : String(6) @title: '销售订单行号1';     // 销售订单行号1
      PurchaseOrder2            : String(10) @title: '采购订单号2';    // 采购订单号2
      PurchaseOrderItem2        : String(6) @title: '采购订单行号2';     // 采购订单行号2
      SalesOrder2               : String(10) @title: '销售订单号2';    // 销售订单号2
      SalesOrderItem2           : String(6) @title: '销售订单行号2';     // 销售订单行号2
      ProductionOrder           : String(12) @title: '生产订单';     // 生产订单
}

//PI交货单关系表
entity PIDeliveryRel {
  key PIOrder                   : String(16) @title: 'PI单号';      // PI单号
  key PIOrderItem               : String(6) @title: 'PI单行号';     // PI单行号
  key DeliveryDocument          : String(16) @title: '交货单号';      // 交货单
  key DeliveryDocumentItem      : String(6) @title: '交货单行号';       // 交货单行号
      ParentItem                : String(6) @title: '上层行项目号';       // 上层行项目号
      zrfc_logid                : UUID @title: '多步ID';            // 多步ID
      SalesOrderType            : String(4) @title: '销售订单类型';     // 销售订单类型
      DeliveryNo1               : String(10) @title: '外向交货单号1';    // 外向交货单号1
      DeliveryNoItem1           : String(6) @title: '外向交货单项目号1';     // 外向交货单项目号1
      InboundDeliveryNo1        : String(10) @title: '内向交货单号1';    // 内向交货单号1
      InboundDeliveryNoItem1    : String(6) @title: '内向交货项目号1';     // 内向交货项目号1
      DeliveryNo2               : String(10) @title: '外向交货单号2';    // 外向交货单号2
      DeliveryNoItem2           : String(6) @title: '外向交货单项目号2';     // 外向交货单项目号2
      InboundDeliveryNo2        : String(10) @title: '内向交货号2';    // 内向交货号2
      InboundDeliveryNoItem2    : String(6) @title: '内向交货项目号2';     // 内向交货项目号2
}

// 银行信息
entity BankInfo {
    key bankAccountNo : String(80) @title: '银行账号';      // 银行账号
    key bankReceiptNo : String(80) @title: '银行回单编号';      // 银行回单编号
    shortUrl : String(200) @title: '短URL';      // 短URL
    memoLine : String(2000) @title: '长URL';      // 长URL
}
