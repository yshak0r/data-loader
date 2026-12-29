export namespace models {
	
	export class LicenseStatus {
	    isActivated: boolean;
	    machineId: string;
	    clientName?: string;
	    authorizedUser?: string;
	    requiresAuth: boolean;
	    isAuthenticated: boolean;
	    issuedAt?: string;
	    expiresAt?: string;
	    daysRemaining?: number;
	    isExpired?: boolean;
	    errorMessage?: string;
	
	    static createFrom(source: any = {}) {
	        return new LicenseStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.isActivated = source["isActivated"];
	        this.machineId = source["machineId"];
	        this.clientName = source["clientName"];
	        this.authorizedUser = source["authorizedUser"];
	        this.requiresAuth = source["requiresAuth"];
	        this.isAuthenticated = source["isAuthenticated"];
	        this.issuedAt = source["issuedAt"];
	        this.expiresAt = source["expiresAt"];
	        this.daysRemaining = source["daysRemaining"];
	        this.isExpired = source["isExpired"];
	        this.errorMessage = source["errorMessage"];
	    }
	}
	export class ActivateResult {
	    success: boolean;
	    message: string;
	    status: LicenseStatus;
	
	    static createFrom(source: any = {}) {
	        return new ActivateResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.message = source["message"];
	        this.status = this.convertValues(source["status"], LicenseStatus);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ApplyPromotionsRequest {
	    companyCode: string;
	    programFrom: string;
	    programTo: string;
	    promotionFrom: string;
	    promotionTo: string;
	    simulate: boolean;
	    action: string;
	    jobId: string;
	
	    static createFrom(source: any = {}) {
	        return new ApplyPromotionsRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.companyCode = source["companyCode"];
	        this.programFrom = source["programFrom"];
	        this.programTo = source["programTo"];
	        this.promotionFrom = source["promotionFrom"];
	        this.promotionTo = source["promotionTo"];
	        this.simulate = source["simulate"];
	        this.action = source["action"];
	        this.jobId = source["jobId"];
	    }
	}
	export class PromotionSummary {
	    total: number;
	    byStatus: Record<string, number>;
	    linesQualified: number;
	    linesApplied: number;
	    linesFailed: number;
	
	    static createFrom(source: any = {}) {
	        return new PromotionSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.total = source["total"];
	        this.byStatus = source["byStatus"];
	        this.linesQualified = source["linesQualified"];
	        this.linesApplied = source["linesApplied"];
	        this.linesFailed = source["linesFailed"];
	    }
	}
	export class RossMessage {
	    number: string;
	    text: string;
	    severity: number;
	    sequence: number;
	    sortOrder: number;
	
	    static createFrom(source: any = {}) {
	        return new RossMessage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.number = source["number"];
	        this.text = source["text"];
	        this.severity = source["severity"];
	        this.sequence = source["sequence"];
	        this.sortOrder = source["sortOrder"];
	    }
	}
	export class PromotionLineRow {
	    promotionCode: string;
	    division: string;
	    orderNumber: string;
	    orderLineNumber: string;
	    customerNumber: string;
	    warehouse: string;
	    partCode: string;
	    priceType: string;
	    priceDate: string;
	    orderQuantity: number;
	    unitSales: string;
	    priceQuantity: number;
	    unitPrice: string;
	    salesPrice: number;
	    lineValue: number;
	    currentDiscount: number;
	    newDiscount: number;
	    lineDiscountPercent: number;
	    lineTax: number;
	
	    static createFrom(source: any = {}) {
	        return new PromotionLineRow(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.promotionCode = source["promotionCode"];
	        this.division = source["division"];
	        this.orderNumber = source["orderNumber"];
	        this.orderLineNumber = source["orderLineNumber"];
	        this.customerNumber = source["customerNumber"];
	        this.warehouse = source["warehouse"];
	        this.partCode = source["partCode"];
	        this.priceType = source["priceType"];
	        this.priceDate = source["priceDate"];
	        this.orderQuantity = source["orderQuantity"];
	        this.unitSales = source["unitSales"];
	        this.priceQuantity = source["priceQuantity"];
	        this.unitPrice = source["unitPrice"];
	        this.salesPrice = source["salesPrice"];
	        this.lineValue = source["lineValue"];
	        this.currentDiscount = source["currentDiscount"];
	        this.newDiscount = source["newDiscount"];
	        this.lineDiscountPercent = source["lineDiscountPercent"];
	        this.lineTax = source["lineTax"];
	    }
	}
	export class PromotionResultRow {
	    companyCode: string;
	    programId: string;
	    promotionCode: string;
	    description: string;
	    promotionStatus: string;
	    applyStatus: string;
	    applyStatusDesc: string;
	    linesQualified: number;
	    linesApplied: number;
	    linesFailed: number;
	
	    static createFrom(source: any = {}) {
	        return new PromotionResultRow(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.companyCode = source["companyCode"];
	        this.programId = source["programId"];
	        this.promotionCode = source["promotionCode"];
	        this.description = source["description"];
	        this.promotionStatus = source["promotionStatus"];
	        this.applyStatus = source["applyStatus"];
	        this.applyStatusDesc = source["applyStatusDesc"];
	        this.linesQualified = source["linesQualified"];
	        this.linesApplied = source["linesApplied"];
	        this.linesFailed = source["linesFailed"];
	    }
	}
	export class ApplyPromotionsResult {
	    outcome: string;
	    errorOccurred: string;
	    message: string;
	    simulate: boolean;
	    request: ApplyPromotionsRequest;
	    promotions: PromotionResultRow[];
	    lines: PromotionLineRow[];
	    messages: RossMessage[];
	    summary: PromotionSummary;
	    durationMs: number;
	    startedAt: string;
	    rawRequest: string;
	    rawResponse: string;
	
	    static createFrom(source: any = {}) {
	        return new ApplyPromotionsResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.outcome = source["outcome"];
	        this.errorOccurred = source["errorOccurred"];
	        this.message = source["message"];
	        this.simulate = source["simulate"];
	        this.request = this.convertValues(source["request"], ApplyPromotionsRequest);
	        this.promotions = this.convertValues(source["promotions"], PromotionResultRow);
	        this.lines = this.convertValues(source["lines"], PromotionLineRow);
	        this.messages = this.convertValues(source["messages"], RossMessage);
	        this.summary = this.convertValues(source["summary"], PromotionSummary);
	        this.durationMs = source["durationMs"];
	        this.startedAt = source["startedAt"];
	        this.rawRequest = source["rawRequest"];
	        this.rawResponse = source["rawResponse"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CleanBreakdownItem {
	    tableName: string;
	    rowsDeleted: number;
	
	    static createFrom(source: any = {}) {
	        return new CleanBreakdownItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.tableName = source["tableName"];
	        this.rowsDeleted = source["rowsDeleted"];
	    }
	}
	export class CleanPreview {
	    warehouses: string[];
	    companyCodes: string[];
	    recordCount: number;
	
	    static createFrom(source: any = {}) {
	        return new CleanPreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.warehouses = source["warehouses"];
	        this.companyCodes = source["companyCodes"];
	        this.recordCount = source["recordCount"];
	    }
	}
	export class CleanTableResult {
	    success: boolean;
	    totalDeleted: number;
	    tableBreakdown: CleanBreakdownItem[];
	    targetWarehouses: string[];
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new CleanTableResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.totalDeleted = source["totalDeleted"];
	        this.tableBreakdown = this.convertValues(source["tableBreakdown"], CleanBreakdownItem);
	        this.targetWarehouses = source["targetWarehouses"];
	        this.message = source["message"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ClearResult {
	    success: boolean;
	    deletedRows: number;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new ClearResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.deletedRows = source["deletedRows"];
	        this.message = source["message"];
	    }
	}
	export class ColumnDefinition {
	    name: string;
	    dataType: string;
	    maxLength: number;
	    isNullable: boolean;
	    isIdentity: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ColumnDefinition(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.dataType = source["dataType"];
	        this.maxLength = source["maxLength"];
	        this.isNullable = source["isNullable"];
	        this.isIdentity = source["isIdentity"];
	    }
	}
	export class ConnectionResult {
	    success: boolean;
	    message: string;
	    latencyMs: number;
	
	    static createFrom(source: any = {}) {
	        return new ConnectionResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.message = source["message"];
	        this.latencyMs = source["latencyMs"];
	    }
	}
	export class ConnectionStatus {
	    connected: boolean;
	    host?: string;
	    database?: string;
	    port?: number;
	    user?: string;
	    table?: string;
	    message?: string;
	
	    static createFrom(source: any = {}) {
	        return new ConnectionStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.connected = source["connected"];
	        this.host = source["host"];
	        this.database = source["database"];
	        this.port = source["port"];
	        this.user = source["user"];
	        this.table = source["table"];
	        this.message = source["message"];
	    }
	}
	export class DatabaseConfig {
	    profileName: string;
	    host: string;
	    port: number;
	    database: string;
	    user: string;
	    password: string;
	    companyCode: string;
	    division: string;
	    authType: string;
	    encrypt: boolean;
	    trustServerCertificate: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DatabaseConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.profileName = source["profileName"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.database = source["database"];
	        this.user = source["user"];
	        this.password = source["password"];
	        this.companyCode = source["companyCode"];
	        this.division = source["division"];
	        this.authType = source["authType"];
	        this.encrypt = source["encrypt"];
	        this.trustServerCertificate = source["trustServerCertificate"];
	    }
	}
	export class DcInventoryWsRow {
	    companyCode: string;
	    division: string;
	    warehouse: string;
	    movementCode: string;
	    partCode: string;
	    icLotNumber: string;
	    dcLicensePlateId: string;
	    binLocation: string;
	    manufacturingDate: string;
	    uom1: string;
	    quantity1: string;
	    uom2: string;
	    quantity2: string;
	
	    static createFrom(source: any = {}) {
	        return new DcInventoryWsRow(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.companyCode = source["companyCode"];
	        this.division = source["division"];
	        this.warehouse = source["warehouse"];
	        this.movementCode = source["movementCode"];
	        this.partCode = source["partCode"];
	        this.icLotNumber = source["icLotNumber"];
	        this.dcLicensePlateId = source["dcLicensePlateId"];
	        this.binLocation = source["binLocation"];
	        this.manufacturingDate = source["manufacturingDate"];
	        this.uom1 = source["uom1"];
	        this.quantity1 = source["quantity1"];
	        this.uom2 = source["uom2"];
	        this.quantity2 = source["quantity2"];
	    }
	}
	export class DcInventoryWsRowResult {
	    rowIndex: number;
	    input: DcInventoryWsRow;
	    returnedRow?: DcInventoryWsRow;
	    outcome: string;
	    message: string;
	    messages: RossMessage[];
	    durationMs: number;
	    rawRequest: string;
	    rawResponse: string;
	
	    static createFrom(source: any = {}) {
	        return new DcInventoryWsRowResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.rowIndex = source["rowIndex"];
	        this.input = this.convertValues(source["input"], DcInventoryWsRow);
	        this.returnedRow = this.convertValues(source["returnedRow"], DcInventoryWsRow);
	        this.outcome = source["outcome"];
	        this.message = source["message"];
	        this.messages = this.convertValues(source["messages"], RossMessage);
	        this.durationMs = source["durationMs"];
	        this.rawRequest = source["rawRequest"];
	        this.rawResponse = source["rawResponse"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class DcInventoryWsBatchResult {
	    direction: string;
	    total: number;
	    succeeded: number;
	    failed: number;
	    skipped: number;
	    cancelled: boolean;
	    durationMs: number;
	    startedAt: string;
	    rows: DcInventoryWsRowResult[];
	
	    static createFrom(source: any = {}) {
	        return new DcInventoryWsBatchResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.direction = source["direction"];
	        this.total = source["total"];
	        this.succeeded = source["succeeded"];
	        this.failed = source["failed"];
	        this.skipped = source["skipped"];
	        this.cancelled = source["cancelled"];
	        this.durationMs = source["durationMs"];
	        this.startedAt = source["startedAt"];
	        this.rows = this.convertValues(source["rows"], DcInventoryWsRowResult);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class DcInventoryWsCsvResult {
	    canceled: boolean;
	    fileName: string;
	    rows: DcInventoryWsRow[];
	
	    static createFrom(source: any = {}) {
	        return new DcInventoryWsCsvResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.canceled = source["canceled"];
	        this.fileName = source["fileName"];
	        this.rows = this.convertValues(source["rows"], DcInventoryWsRow);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class DcInventoryWsRowValidation {
	    rowIndex: number;
	    valid: boolean;
	    errors: string[];
	    warnings: string[];
	
	    static createFrom(source: any = {}) {
	        return new DcInventoryWsRowValidation(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.rowIndex = source["rowIndex"];
	        this.valid = source["valid"];
	        this.errors = source["errors"];
	        this.warnings = source["warnings"];
	    }
	}
	export class DistinctValuesParams {
	    domain: string;
	    targetTable?: string;
	    columnName: string;
	    search?: string;
	    limit?: number;
	
	    static createFrom(source: any = {}) {
	        return new DistinctValuesParams(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.domain = source["domain"];
	        this.targetTable = source["targetTable"];
	        this.columnName = source["columnName"];
	        this.search = source["search"];
	        this.limit = source["limit"];
	    }
	}
	export class DistinctValuesResult {
	    values: string[];
	    totalCount: number;
	    truncated: boolean;
	    hasBlanks: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DistinctValuesResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.values = source["values"];
	        this.totalCount = source["totalCount"];
	        this.truncated = source["truncated"];
	        this.hasBlanks = source["hasBlanks"];
	    }
	}
	export class DryRunCounts {
	    total: number;
	    valid: number;
	    errors: number;
	    loaded: number;
	    pending: number;
	
	    static createFrom(source: any = {}) {
	        return new DryRunCounts(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.total = source["total"];
	        this.valid = source["valid"];
	        this.errors = source["errors"];
	        this.loaded = source["loaded"];
	        this.pending = source["pending"];
	    }
	}
	export class RuleBreakdownItem {
	    ruleName: string;
	    errorCount: number;
	
	    static createFrom(source: any = {}) {
	        return new RuleBreakdownItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ruleName = source["ruleName"];
	        this.errorCount = source["errorCount"];
	    }
	}
	export class DryRunResult {
	    success: boolean;
	    counts: DryRunCounts;
	    ruleBreakdown?: RuleBreakdownItem[];
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new DryRunResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.counts = this.convertValues(source["counts"], DryRunCounts);
	        this.ruleBreakdown = this.convertValues(source["ruleBreakdown"], RuleBreakdownItem);
	        this.message = source["message"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class FileDialogResult {
	    canceled: boolean;
	    filePath?: string;
	    fileName?: string;
	
	    static createFrom(source: any = {}) {
	        return new FileDialogResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.canceled = source["canceled"];
	        this.filePath = source["filePath"];
	        this.fileName = source["fileName"];
	    }
	}
	export class GridCounts {
	    total: number;
	    valid: number;
	    error: number;
	    loaded: number;
	    failed: number;
	
	    static createFrom(source: any = {}) {
	        return new GridCounts(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.total = source["total"];
	        this.valid = source["valid"];
	        this.error = source["error"];
	        this.loaded = source["loaded"];
	        this.failed = source["failed"];
	    }
	}
	export class GridQueryParams {
	    page: number;
	    pageSize: number;
	    statusFilter: string;
	    search: string;
	    domain: string;
	    targetTable?: string;
	    columnFilters?: Record<string, string>;
	
	    static createFrom(source: any = {}) {
	        return new GridQueryParams(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.page = source["page"];
	        this.pageSize = source["pageSize"];
	        this.statusFilter = source["statusFilter"];
	        this.search = source["search"];
	        this.domain = source["domain"];
	        this.targetTable = source["targetTable"];
	        this.columnFilters = source["columnFilters"];
	    }
	}
	export class GridQueryResult {
	    rows: any[];
	    total: number;
	    counts: GridCounts;
	    connected: boolean;
	    columns?: ColumnDefinition[];
	
	    static createFrom(source: any = {}) {
	        return new GridQueryResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.rows = source["rows"];
	        this.total = source["total"];
	        this.counts = this.convertValues(source["counts"], GridCounts);
	        this.connected = source["connected"];
	        this.columns = this.convertValues(source["columns"], ColumnDefinition);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class InventoryAdjustmentChar {
	    sequenceLinkNumber: string;
	    characteristicCode: string;
	    characteristicText: string;
	    characteristicNumeric: string;
	
	    static createFrom(source: any = {}) {
	        return new InventoryAdjustmentChar(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sequenceLinkNumber = source["sequenceLinkNumber"];
	        this.characteristicCode = source["characteristicCode"];
	        this.characteristicText = source["characteristicText"];
	        this.characteristicNumeric = source["characteristicNumeric"];
	    }
	}
	export class InventoryAdjustmentControl {
	    companyCode: string;
	    movementCode: string;
	    transNumber: string;
	    movementDate: string;
	    transactionDescription: string;
	    costCenter: string;
	    division: string;
	
	    static createFrom(source: any = {}) {
	        return new InventoryAdjustmentControl(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.companyCode = source["companyCode"];
	        this.movementCode = source["movementCode"];
	        this.transNumber = source["transNumber"];
	        this.movementDate = source["movementDate"];
	        this.transactionDescription = source["transactionDescription"];
	        this.costCenter = source["costCenter"];
	        this.division = source["division"];
	    }
	}
	export class InventoryAdjustmentLine {
	    sequenceLinkNumber: string;
	    lineNumber: string;
	    warehouse: string;
	    partCode: string;
	    icStatusCode: string;
	    icLotNumber: string;
	    binLocation: string;
	    mhNumber: string;
	    uom1: string;
	    quantity1: string;
	    uom2: string;
	    quantity2: string;
	    unitCost: string;
	    creationDate: string;
	    manufacturingDate: string;
	    expiryDate: string;
	    bestBeforeDate: string;
	    icRetestDate: string;
	    icVendorLotNumber: string;
	    qualityDocNbr: string;
	    creditCode: string;
	    creditAcc: string;
	    debitCode: string;
	    debitAcc: string;
	
	    static createFrom(source: any = {}) {
	        return new InventoryAdjustmentLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sequenceLinkNumber = source["sequenceLinkNumber"];
	        this.lineNumber = source["lineNumber"];
	        this.warehouse = source["warehouse"];
	        this.partCode = source["partCode"];
	        this.icStatusCode = source["icStatusCode"];
	        this.icLotNumber = source["icLotNumber"];
	        this.binLocation = source["binLocation"];
	        this.mhNumber = source["mhNumber"];
	        this.uom1 = source["uom1"];
	        this.quantity1 = source["quantity1"];
	        this.uom2 = source["uom2"];
	        this.quantity2 = source["quantity2"];
	        this.unitCost = source["unitCost"];
	        this.creationDate = source["creationDate"];
	        this.manufacturingDate = source["manufacturingDate"];
	        this.expiryDate = source["expiryDate"];
	        this.bestBeforeDate = source["bestBeforeDate"];
	        this.icRetestDate = source["icRetestDate"];
	        this.icVendorLotNumber = source["icVendorLotNumber"];
	        this.qualityDocNbr = source["qualityDocNbr"];
	        this.creditCode = source["creditCode"];
	        this.creditAcc = source["creditAcc"];
	        this.debitCode = source["debitCode"];
	        this.debitAcc = source["debitAcc"];
	    }
	}
	export class InventoryAdjustmentRequest {
	    direction: string;
	    control: InventoryAdjustmentControl;
	    lines: InventoryAdjustmentLine[];
	    chars: InventoryAdjustmentChar[];
	
	    static createFrom(source: any = {}) {
	        return new InventoryAdjustmentRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.direction = source["direction"];
	        this.control = this.convertValues(source["control"], InventoryAdjustmentControl);
	        this.lines = this.convertValues(source["lines"], InventoryAdjustmentLine);
	        this.chars = this.convertValues(source["chars"], InventoryAdjustmentChar);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class InventoryAdjustmentResult {
	    outcome: string;
	    errorOccurred: string;
	    message: string;
	    direction: string;
	    service: string;
	    request: InventoryAdjustmentRequest;
	    control?: InventoryAdjustmentControl;
	    lines: InventoryAdjustmentLine[];
	    chars: InventoryAdjustmentChar[];
	    messages: RossMessage[];
	    durationMs: number;
	    startedAt: string;
	    rawRequest: string;
	    rawResponse: string;
	
	    static createFrom(source: any = {}) {
	        return new InventoryAdjustmentResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.outcome = source["outcome"];
	        this.errorOccurred = source["errorOccurred"];
	        this.message = source["message"];
	        this.direction = source["direction"];
	        this.service = source["service"];
	        this.request = this.convertValues(source["request"], InventoryAdjustmentRequest);
	        this.control = this.convertValues(source["control"], InventoryAdjustmentControl);
	        this.lines = this.convertValues(source["lines"], InventoryAdjustmentLine);
	        this.chars = this.convertValues(source["chars"], InventoryAdjustmentChar);
	        this.messages = this.convertValues(source["messages"], RossMessage);
	        this.durationMs = source["durationMs"];
	        this.startedAt = source["startedAt"];
	        this.rawRequest = source["rawRequest"];
	        this.rawResponse = source["rawResponse"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class LicenseFileResult {
	    canceled: boolean;
	    filePath?: string;
	    fileName?: string;
	    fileContent?: string;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new LicenseFileResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.canceled = source["canceled"];
	        this.filePath = source["filePath"];
	        this.fileName = source["fileName"];
	        this.fileContent = source["fileContent"];
	        this.error = source["error"];
	    }
	}
	
	export class LoaderResult {
	    success: boolean;
	    loaded: number;
	    failed: number;
	    batchId: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new LoaderResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.loaded = source["loaded"];
	        this.failed = source["failed"];
	        this.batchId = source["batchId"];
	        this.message = source["message"];
	    }
	}
	export class OperatorLoginResult {
	    success: boolean;
	    message: string;
	    status: LicenseStatus;
	
	    static createFrom(source: any = {}) {
	        return new OperatorLoginResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.message = source["message"];
	        this.status = this.convertValues(source["status"], LicenseStatus);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PromotionJob {
	    jobId: string;
	    companyCode: string;
	    action: string;
	    simulate: boolean;
	    status: string;
	    cancelRequested: boolean;
	    promosTotal: number;
	    promosDone: number;
	    currentPromotion: string;
	    message: string;
	    startedAt: string;
	    updatedAt: string;
	    endedAt: string;
	    secondsSinceUpdate: number;
	    found: boolean;
	    callError: string;
	    callDone: boolean;
	    callResult?: ApplyPromotionsResult;
	    result?: ApplyPromotionsResult;
	    lastMessageNo: number;
	
	    static createFrom(source: any = {}) {
	        return new PromotionJob(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.jobId = source["jobId"];
	        this.companyCode = source["companyCode"];
	        this.action = source["action"];
	        this.simulate = source["simulate"];
	        this.status = source["status"];
	        this.cancelRequested = source["cancelRequested"];
	        this.promosTotal = source["promosTotal"];
	        this.promosDone = source["promosDone"];
	        this.currentPromotion = source["currentPromotion"];
	        this.message = source["message"];
	        this.startedAt = source["startedAt"];
	        this.updatedAt = source["updatedAt"];
	        this.endedAt = source["endedAt"];
	        this.secondsSinceUpdate = source["secondsSinceUpdate"];
	        this.found = source["found"];
	        this.callError = source["callError"];
	        this.callDone = source["callDone"];
	        this.callResult = this.convertValues(source["callResult"], ApplyPromotionsResult);
	        this.result = this.convertValues(source["result"], ApplyPromotionsResult);
	        this.lastMessageNo = source["lastMessageNo"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class PromotionListItem {
	    programId: string;
	    promotionCode: string;
	    description: string;
	    status: string;
	    effectiveStart: string;
	    effectiveEnd: string;
	
	    static createFrom(source: any = {}) {
	        return new PromotionListItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.programId = source["programId"];
	        this.promotionCode = source["promotionCode"];
	        this.description = source["description"];
	        this.status = source["status"];
	        this.effectiveStart = source["effectiveStart"];
	        this.effectiveEnd = source["effectiveEnd"];
	    }
	}
	
	
	export class RossConnectConfig {
	    endpointUrl: string;
	    soapAction: string;
	    host: string;
	    port: string;
	    username: string;
	    password: string;
	    application: string;
	    methodNamespace: string;
	    database: string;
	    timeoutSeconds: number;
	
	    static createFrom(source: any = {}) {
	        return new RossConnectConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.endpointUrl = source["endpointUrl"];
	        this.soapAction = source["soapAction"];
	        this.host = source["host"];
	        this.port = source["port"];
	        this.username = source["username"];
	        this.password = source["password"];
	        this.application = source["application"];
	        this.methodNamespace = source["methodNamespace"];
	        this.database = source["database"];
	        this.timeoutSeconds = source["timeoutSeconds"];
	    }
	}
	
	
	export class SaveFileResult {
	    success: boolean;
	    filePath?: string;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new SaveFileResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.filePath = source["filePath"];
	        this.error = source["error"];
	    }
	}
	export class StagingTableInfo {
	    schemaName: string;
	    tableName: string;
	    fullName: string;
	    rowCount: number;
	    isStandard: boolean;
	    hasStatusFlag: boolean;
	    createDate: string;
	
	    static createFrom(source: any = {}) {
	        return new StagingTableInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.schemaName = source["schemaName"];
	        this.tableName = source["tableName"];
	        this.fullName = source["fullName"];
	        this.rowCount = source["rowCount"];
	        this.isStandard = source["isStandard"];
	        this.hasStatusFlag = source["hasStatusFlag"];
	        this.createDate = source["createDate"];
	    }
	}
	export class TableResult {
	    success: boolean;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new TableResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.message = source["message"];
	    }
	}
	export class UploadResult {
	    success: boolean;
	    totalRows: number;
	    message: string;
	    domain: string;
	
	    static createFrom(source: any = {}) {
	        return new UploadResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.totalRows = source["totalRows"];
	        this.message = source["message"];
	        this.domain = source["domain"];
	    }
	}

}

export namespace scripts {
	
	export class ScriptSlotInfo {
	    slot: string;
	    domain: string;
	    label: string;
	    description: string;
	    defaultFileName: string;
	    currentFileName: string;
	    filePath?: string;
	    content: string;
	    isCustom: boolean;
	    isLoaded: boolean;
	    lastUpdated?: string;
	
	    static createFrom(source: any = {}) {
	        return new ScriptSlotInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.slot = source["slot"];
	        this.domain = source["domain"];
	        this.label = source["label"];
	        this.description = source["description"];
	        this.defaultFileName = source["defaultFileName"];
	        this.currentFileName = source["currentFileName"];
	        this.filePath = source["filePath"];
	        this.content = source["content"];
	        this.isCustom = source["isCustom"];
	        this.isLoaded = source["isLoaded"];
	        this.lastUpdated = source["lastUpdated"];
	    }
	}

}

