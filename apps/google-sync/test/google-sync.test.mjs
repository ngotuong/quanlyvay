import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { GOOGLE_SYNC_SELECTS } from "../../web/src/lib/export/columns.mjs";

const appRoot = path.resolve(import.meta.dirname, "..");
const source = (await Promise.all(["Config.js", "Shared.js", "Core.js", "Code.js", "Investment.js"].map((file) => readFile(path.join(appRoot, "src", file), "utf8")))).join("\n");

class MockRange {
  constructor(sheet, row = 1, column = 1, rows = 1, columns = 1) { this.sheet = sheet; this.row = row; this.column = column; this.rows = rows; this.columns = columns; }
  setValues(values) { values.forEach((line, r) => line.forEach((value, c) => { this.sheet.cells[`${this.row + r},${this.column + c}`] = value; })); return this; }
  getValues() { return Array.from({ length: this.rows }, (_, r) => Array.from({ length: this.columns }, (_, c) => this.sheet.cells[`${this.row + r},${this.column + c}`] ?? this.sheet.dataValues[this.row + r - 1]?.[this.column + c - 1] ?? "")); }
  isBlank() { return this.getValues().flat().every((value) => value === "" || value === null); }
  setBackground() { return this; } setFontColor() { return this; } setFontWeight() { return this; } setWrap() { return this; }
  setNumberFormat() { return this; } createFilter() { this.sheet.filterCount += 1; return this; } merge() { return this; } setFontSize() { return this; }
}
class MockSheet {
  capacity = 1000;
  getMaxRows() { return this.capacity; }
  insertRowsAfter(last,count) { assert.equal(last,this.capacity); this.capacity+=count; }
  constructor(name, dataValues = [[""]]) { this.name = name; this.dataValues = dataValues; this.cells = {}; this.clearCount = 0; this.filterCount = 0; this.columnWidths = new Map(); }
  getName() { return this.name; } clear() { this.cells = {}; this.dataValues = [[""]]; this.clearCount += 1; return this; }
  getRange(row, column, rows, columns) { return typeof row === "string" ? new MockRange(this) : new MockRange(this, row, column, rows, columns); }
  getFilter() { return this.filterCount ? { remove: () => { this.filterCount = 0; } } : null; }
  getLastRow() { return Math.max(this.dataValues.length, ...Object.keys(this.cells).map(key => Number(key.split(",")[0]))); }
  getDataRange() { return new MockRange(this, 1, 1, this.getLastRow(), Math.max(...this.dataValues.map(row => row.length), ...Object.keys(this.cells).map(key => Number(key.split(",")[1])))); } setFrozenRows() { return this; } setHiddenGridlines() { return this; }
  autoResizeColumns() { return this; } getColumnWidth(column) { return this.columnWidths.get(column) || 50; }
  setColumnWidth(column, width) { this.columnWidths.set(column, width); return this; }
}
class MockSpreadsheet {
  constructor(id = "target") { this.id = id; this.sheets = []; this.timeZone = null; }
  getId() { return this.id; } getSheets() { return this.sheets; }
  setSpreadsheetTimeZone(value) { this.timeZone = value; return this; }
  getSpreadsheetTimeZone() { return this.timeZone; }
  getSheetByName(name) { return this.sheets.find((sheet) => sheet.name === name) || null; }
  insertSheet(name, index) { const sheet = new MockSheet(name); if (index === 0) this.sheets.unshift(sheet); else this.sheets.push(sheet); return sheet; }
  deleteSheet(sheet) { this.sheets = this.sheets.filter((candidate) => candidate !== sheet); }
}

function makeContext(overrides = {}) {
  const context = vm.createContext({ console, Date, JSON, Number, String, Error, encodeURIComponent, ...overrides });
  if (context.SpreadsheetApp) context.SpreadsheetApp.flush ??= () => {};
  vm.runInContext(source, context);
  return context;
}
function call(context, expression) { return vm.runInContext(expression, context); }
function emptyTables(overrides = {}) {
  return {
    counterparties: [],
    loans: [],
    transactions: [],
    lifecycleEvents: [],
    loanTermCorrections: [],
    settlementReversals: [],
    principalRestructures: [],
    principalRestructureReversals: [],
    legacyLoanOnboardings: [],
    interestPeriods: [],
    expenses: [],
    notifications: [],
    auditLogs: [],
    ...overrides,
  };
}

test("owner menu exposes incremental, full and snapshot operations", () => {
  const items = [];
  const menu = {
    addItem(label, handler) { items.push([label, handler]); return this; },
    addToUi() { return this; },
  };
  const context = makeContext({ SpreadsheetApp: { getUi: () => ({ createMenu: (name) => { assert.equal(name, "Quản Lý Vay"); return menu; } }) } });
  call(context, "onOpen()");
  assert.deepEqual(items, [
    ["Đồng bộ ngay", "runGoogleSheetSync"],
    ["Đồng bộ đầy đủ", "runGoogleSheetFullSync"],
    ["Tạo snapshot tuần", "runWeeklySnapshot"],
  ]);
});

test("sync, snapshot and restore refuse work while the common lock is held", () => {
  let reads = 0;
  const context = makeContext({
    LockService: { getScriptLock: () => ({ waitLock() { throw new Error("lock busy"); } }) },
    SpreadsheetApp: { getActive() { reads++; } },
  });
  for (const operation of ["runGoogleSheetSync()", "runWeeklySnapshot()", 'restoreSnapshotById("fake")', "installGoogleSyncInfrastructure()", "refreshGoogleSheetContract()"])
    assert.throws(() => call(context, operation), /lock busy/);
  assert.equal(reads, 0);
});

test("partial sheet failure preserves last success and blocks snapshots until full retry", () => {
  const values = new Map([["LAST_SYNC_AT", "prior-success"], ["SYNC_CURSOR", "prior-version"]]);
  const properties = { getProperty: key => values.get(key) || ({SYNC_API_URL:"https://sync.test",SYNC_API_SECRET:"fake"}[key] ?? ""), setProperty: (key,value) => values.set(key,value) };
  let released = 0;
  const spreadsheet = new MockSpreadsheet();
  const broken = new MockSheet("Đối tác"); broken.clear = () => { throw new Error("sheet write failure"); }; spreadsheet.sheets.push(broken);
  const context = makeContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() { released++; } }) },
    PropertiesService: { getScriptProperties: () => properties },
    SpreadsheetApp: { getActive: () => spreadsheet },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({schemaVersion:3,sourceVersion:"new",generatedAt:"2026-09-07T00:00:00Z",tables:emptyTables()}) }) },
  });
  assert.throws(() => call(context, "runGoogleSheetSync()"), /sheet write failure/);
  assert.equal(values.get("LAST_SYNC_AT"), "prior-success");
  assert.equal(values.get("SYNC_CURSOR"), "prior-version");
  assert.equal(values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
  assert.throws(() => call(context, "runWeeklySnapshot()"), /đồng bộ thành công/);
  broken.clear = MockSheet.prototype.clear;
  context.UrlFetchApp.fetch = url => {
    assert.equal(url, "https://sync.test/api/google-sync/export");
    return {getResponseCode: () => 200,getContentText: () => JSON.stringify({schemaVersion:3,sourceVersion:"new",generatedAt:"2026-09-07T00:00:00Z",tables:emptyTables()})};
  };
  call(context, "runGoogleSheetSync()");
  assert.equal(values.get("SYNC_WRITE_STATE"), "COMPLETED");
  assert.equal(values.get("SYNC_CURSOR"), "new");
  assert.equal(released, 3);
});

test("sheet contract includes every reconciliation dataset", () => {
  const context = makeContext();
  assert.deepEqual(Array.from(call(context, "SYNC_SHEETS.map(item => item.name)")), ["Đối tác", "Khoản vay", "Giao dịch", "Sự kiện", "Điều chỉnh khoản vay", "Hoàn tác tất toán", "Giảm gốc mở kỳ mới", "Hoàn tác giảm gốc", "Khởi tạo khoản cũ", "Kỳ lãi", "Chi phí", "Thông báo", "Lịch sử", "Mốc chu kỳ lãi"]);
});

test("row mapping keeps IDs as text and VND as numeric when safe", () => {
  const context = makeContext();
  const row = call(context, `buildSheetRows_(SYNC_SHEETS[1], [{id:"loan-1",original_principal_vnd:"10000000"}])[0]`);
  assert.equal(row[0], "loan-1"); assert.equal(row[5], 10000000);
});

test("unsafe VND integers remain text to avoid JavaScript precision loss", () => {
  const context = makeContext();
  assert.equal(call(context, `normalizeCell_("9007199254740993", "money")`), "9007199254740993");
});

test("audit bigint identifiers remain exact text", () => {
  const context = makeContext();
  const row = call(context, `buildSheetRows_(SYNC_SHEETS[12], [{id:"9007199254740993"}])[0]`);
  assert.equal(row[0], "9007199254740993");
});

test("user text that resembles a formula is escaped before writing to Sheets", () => {
  const context = makeContext();
  context.formulaText = '=IMPORTXML("https://example.test")';
  assert.equal(call(context, `normalizeCell_(formulaText, "text")`), "'=IMPORTXML(\"https://example.test\")");
  assert.equal(call(context, `normalizeCell_("Ghi chú bình thường", "text")`), "Ghi chú bình thường");
});

test("text cells escape leading formula operators, tabs and carriage returns only", () => {
  const context = makeContext();
  for (const prefix of ["=", "+", "-", "@", "\t", "\r", "\r\n"]) {
    context.value = prefix + "=1+2";
    assert.equal(call(context, 'normalizeCell_(value, "text")'), "'" + context.value);
  }
  context.value = "A\tB\rC";
  assert.equal(call(context, 'normalizeCell_(value, "text")'), context.value);
  assert.equal(call(context, 'normalizeCell_("-123", "money")'), -123);
});

test("export URL carries encoded incremental cursor", () => {
  const context = makeContext();
  assert.equal(call(context, `buildExportUrl_("https://example.test/", "2026-08-01T10:00:00+00:00")`), "https://example.test/api/google-sync/export?cursor=2026-08-01T10%3A00%3A00%2B00%3A00");
});

test("payload validation rejects wrong schema", () => {
  const context = makeContext();
  assert.throws(() => call(context, `validatePayload_({schemaVersion:1,sourceVersion:"x"})`), /không hợp lệ/);
});

test("payload validation rejects an incomplete or malformed full snapshot", () => {
  const context = makeContext();
  context.missingTablePayload = {
    schemaVersion: 3,
    sourceVersion: "v1",
    generatedAt: "2026-10-22T00:00:00Z",
    tables: emptyTables(),
  };
  delete context.missingTablePayload.tables.auditLogs;
  assert.throws(() => call(context, "validatePayload_(missingTablePayload)"), /auditLogs/);

  context.malformedTablePayload = {
    schemaVersion: 3,
    sourceVersion: "v1",
    generatedAt: "2026-10-22T00:00:00Z",
    tables: emptyTables({ loans: {} }),
  };
  assert.throws(() => call(context, "validatePayload_(malformedTablePayload)"), /loans/);

  context.malformedRowPayload = {
    schemaVersion: 3,
    sourceVersion: "v1",
    generatedAt: "2026-10-22T00:00:00Z",
    tables: emptyTables({ loans: [null] }),
  };
  assert.throws(() => call(context, "validatePayload_(malformedRowPayload)"), /loans/);
});

test("incomplete full snapshots are rejected before any sheet is cleared", () => {
  const spreadsheet = new MockSpreadsheet();
  const counterparties = new MockSheet("Đối tác");
  counterparties.cells["2,1"] = "existing-row";
  spreadsheet.sheets.push(counterparties);
  const tables = emptyTables();
  delete tables.auditLogs;
  const context = makeContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => key === "SYNC_API_URL" ? "https://sync.test" : key === "SYNC_API_SECRET" ? "secret" : "",
      setProperty() {},
    }) },
    SpreadsheetApp: { getActive: () => spreadsheet },
    UrlFetchApp: { fetch: () => ({
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ schemaVersion: 3, sourceVersion: "v1", generatedAt: "2026-10-22T00:00:00Z", tables }),
    }) },
  });
  assert.throws(() => call(context, "runGoogleSheetSync()"), /auditLogs/);
  assert.equal(counterparties.clearCount, 0);
  assert.equal(counterparties.cells["2,1"], "existing-row");
});

test("production sync configuration removes an obsolete Vercel protection bypass", () => {
  const values = new Map([["VERCEL_PROTECTION_BYPASS_SECRET", "old-preview-bypass"]]);
  const properties = {
    setProperties: (entries) => Object.entries(entries).forEach(([key, value]) => values.set(key, value)),
    setProperty: (key, value) => values.set(key, value),
    deleteProperty: (key) => values.delete(key),
  };
  const context = makeContext({ PropertiesService: { getScriptProperties: () => properties } });
  const result = call(context, `configureGoogleSync("https://quan-ly-vay-ca-nhan.vercel.app/", "1234567890abcdef", "")`);
  assert.equal(result.syncApiUrl, "https://quan-ly-vay-ca-nhan.vercel.app");
  assert.equal(result.protectionBypassConfigured, false);
  assert.equal(values.get("SYNC_API_SECRET"), "1234567890abcdef");
  assert.equal(values.has("VERCEL_PROTECTION_BYPASS_SECRET"), false);
});

test("retention keeps newest 12 weekly snapshots", () => {
  const context = makeContext();
  context.snapshots = Array.from({ length: 15 }, (_, index) => ({ id: `s${index}`, createdAt: new Date(2026, 0, index + 1) }));
  assert.deepEqual(Array.from(call(context, `selectSnapshotIdsToTrash_(snapshots, 12)`)), ["s2", "s1", "s0"]);
});

test("full snapshot writes overview and all data tabs idempotently", () => {
  const spreadsheet = new MockSpreadsheet();
  const context = makeContext(); context.spreadsheet = spreadsheet;
  context.payload = { schemaVersion: 3, sourceVersion: "v1", generatedAt: "2026-08-01T00:00:00Z", tables: emptyTables({ counterparties: [{ id: "c1", name: "A" }] }) };
  call(context, "applyPayloadToSpreadsheet_(spreadsheet, payload)");
  call(context, "applyPayloadToSpreadsheet_(spreadsheet, payload)");
  assert.equal(spreadsheet.sheets.length, 15);
  assert.equal(spreadsheet.getSheetByName("Đối tác").cells["2,1"], "c1");
  assert.equal(spreadsheet.getSheetByName("Đối tác").clearCount, 2);
  assert.equal(spreadsheet.getSheetByName("Đối tác").filterCount, 1);
  assert.equal(spreadsheet.getSheetByName("Hoàn tác giảm gốc").columnWidths.get(5), 150);
});

test("sync stores source cursor then skips unchanged payload", () => {
  const spreadsheet = new MockSpreadsheet(); const values = new Map(); let fetchCount = 0;
  const payloads = [
    { schemaVersion: 3, sourceVersion: "v1", generatedAt: "2026-08-01T00:00:00Z", unchanged: false, tables: emptyTables() },
    { schemaVersion: 3, sourceVersion: "v1", unchanged: true },
  ];
  const context = makeContext({
    SpreadsheetApp: { getActive: () => spreadsheet }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => values.get(key) || (key === "SYNC_API_URL" ? "https://sync.test" : key === "SYNC_API_SECRET" ? "secret" : key === "VERCEL_PROTECTION_BYPASS_SECRET" ? "bypass-secret" : ""), setProperty: (key, value) => values.set(key, value) }) },
    UrlFetchApp: { fetch: (_url, options) => { assert.equal(options.headers["x-sync-secret"], "secret"); assert.equal(options.headers["x-vercel-protection-bypass"], "bypass-secret"); const body = payloads[fetchCount++]; return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) }; } },
  });
  assert.equal(call(context, "runGoogleSheetSync()").unchanged, false);
  assert.equal(values.get("SYNC_CURSOR"), "v1");
  values.set("LAST_SYNC_AT", "stale-success-marker");
  assert.equal(call(context, "runGoogleSheetSync()").unchanged, true);
  assert.notEqual(values.get("LAST_SYNC_AT"), "stale-success-marker");
  assert.equal(spreadsheet.timeZone, "Asia/Ho_Chi_Minh");
  assert.equal(spreadsheet.getSheetByName("Khoản vay").cells["1,8"], "Số ngày (nếu có)");
  assert.equal(spreadsheet.getSheetByName("Khoản vay").cells["1,9"], "Ngày đáo hạn (nếu có)");
});

test("contract refresh repairs timezone and headers without clearing data", () => {
  const spreadsheet = new MockSpreadsheet();
  spreadsheet.sheets.push(new MockSheet("Khoản vay"));
  spreadsheet.getSheetByName("Khoản vay").cells["2,1"] = "loan-kept";
  const context = makeContext({ SpreadsheetApp: { getActive: () => spreadsheet },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ setProperty() {} }) },
  });
  const result = call(context, "refreshGoogleSheetContract()");
  assert.equal(result.timeZone, "Asia/Ho_Chi_Minh");
  assert.equal(result.sheetCount, 14);
  assert.equal(spreadsheet.getSheetByName("Khoản vay").cells["1,8"], "Số ngày (nếu có)");
  assert.equal(spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "loan-kept");
});

test("full sync clears only the source cursor before fetching canonical data", () => {
  const spreadsheet = new MockSpreadsheet();
  const values = new Map([["SYNC_CURSOR", "stale-cursor"]]);
  const context = makeContext({
    SpreadsheetApp: { getActive: () => spreadsheet },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => values.get(key) || (key === "SYNC_API_URL" ? "https://sync.test" : key === "SYNC_API_SECRET" ? "secret" : ""),
      setProperty: (key, value) => values.set(key, value),
      deleteProperty: (key) => values.delete(key),
    }) },
    UrlFetchApp: { fetch: (url) => {
      assert.equal(url, "https://sync.test/api/google-sync/export");
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ schemaVersion: 3, sourceVersion: "fresh", generatedAt: "2026-08-04T00:00:00Z", tables: emptyTables() }) };
    } },
  });
  assert.equal(call(context, "runGoogleSheetFullSync()").unchanged, false);
  assert.equal(values.get("SYNC_CURSOR"), "fresh");
});

test("restore copies snapshot values without any Supabase write path", () => {
  const sourceBook = new MockSpreadsheet("snapshot"); sourceBook.sheets.push(new MockSheet("Đối tác", [["ID", "Tên"], ["c1", "Bản sao"]]));
  const targetBook = new MockSpreadsheet("live");
  const values = new Map([["SYNC_CURSOR", "current-source-version"]]);
  const context = makeContext({
    SpreadsheetApp: { openById: (id) => { assert.equal(id, "snapshot"); return sourceBook; }, getActive: () => targetBook },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ setProperty: (key, value) => values.set(key, value), deleteProperty: (key) => values.delete(key) }) },
  });
  const result = call(context, `restoreSnapshotById("snapshot")`);
  assert.equal(result.sheetCount, 1); assert.equal(targetBook.getSheetByName("Đối tác").cells["2,2"], "Bản sao");
  assert.equal(values.has("SYNC_CURSOR"), false);
});

test("infrastructure setup defers hourly sync until API configuration exists", () => {
  const spreadsheet = new MockSpreadsheet("bound-sheet"); spreadsheet.sheets.push(new MockSheet("Sheet1"));
  const values = new Map(); let folderCreates = 0; let triggers = [];
  const triggerBuilder = (handler) => ({
    timeBased() { return this; }, everyHours() { return this; }, onWeekDay() { return this; }, atHour() { return this; },
    create() { const trigger = { getHandlerFunction: () => handler }; triggers.push(trigger); return trigger; },
  });
  const context = makeContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    SpreadsheetApp: { getActive: () => spreadsheet },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => values.get(key) || "", setProperty: (key, value) => values.set(key, value) }) },
    DriveApp: { createFolder: (name) => { assert.equal(name, "QuanLyVayCaNhan_Backups"); folderCreates += 1; return { getId: () => "folder-1" }; } },
    ScriptApp: {
      WeekDay: { SUNDAY: "SUNDAY" }, getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (trigger) => { triggers = triggers.filter((candidate) => candidate !== trigger); }, newTrigger: triggerBuilder,
    },
  });
  const initialResult = call(context, "installGoogleSyncInfrastructure()");
  assert.equal(initialResult.triggerCount, 1);
  assert.equal(initialResult.syncTriggerInstalled, false);
  assert.equal(initialResult.backupFolderId, "folder-1");
  assert.equal(triggers.length, 1);

  values.set("SYNC_API_URL", "https://sync.test");
  values.set("SYNC_API_SECRET", "secret");
  const configuredResult = call(context, "installGoogleSyncInfrastructure()");
  assert.equal(configuredResult.triggerCount, 2);
  assert.equal(configuredResult.syncTriggerInstalled, true);
  assert.equal(folderCreates, 1); assert.equal(triggers.length, 2); assert.equal(spreadsheet.sheets.length, 15);
  assert.equal(spreadsheet.getSheetByName("Sheet1"), null);
});

function repairHarness() {
  const spreadsheet = new MockSpreadsheet();
  const values = new Map([["SYNC_API_URL", "https://sync.test"], ["SYNC_API_SECRET", "fake"],
    ["SYNC_CURSOR", "v1"], ["LAST_SYNC_AT", "prior-success"], ["SYNC_WRITE_STATE", "COMPLETED"], ["BACKUP_FOLDER_ID", "fake-folder"]]);
  const requests = [];
  const payload = { schemaVersion: 3, sourceVersion: "v1", generatedAt: "2026-11-29T00:00:00Z",
    tables: emptyTables({ loans: [{ id: "synthetic-loan" }] }) };
  let locked = false;
  const context = makeContext({
    SpreadsheetApp: { getActive: () => { assert(locked, "Workbook operations require shared lock"); return spreadsheet; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => values.get(key) || "",
      setProperty: (key, value) => values.set(key, value), deleteProperty: key => values.delete(key) }) },
    LockService: { getScriptLock: () => ({ waitLock() { assert(!locked); locked = true; }, releaseLock() { assert(locked); locked = false; } }) },
    UrlFetchApp: { fetch(url) {
      requests.push(url);
      const body = url.includes("cursor=") ? { schemaVersion: 3, sourceVersion: "v1", unchanged: true } : payload;
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
    } },
    ScriptApp: { getProjectTriggers: () => [], WeekDay: { SUNDAY: 0 }, newTrigger: () => {
      const builder = { timeBased: () => builder, everyHours: () => builder, onWeekDay: () => builder, atHour: () => builder, create() {} }; return builder;
    } },
  });
  context.spreadsheet = spreadsheet; context.payload = payload;
  call(context, "applyPayloadToSpreadsheet_(spreadsheet,payload)");
  return { context, spreadsheet, values, requests, isLocked: () => locked };
}

test("C127 reinstall preserves synchronized rows, cursor, overview and successful state under one lock", () => {
  const h = repairHarness();
  const loanSheet = h.spreadsheet.getSheetByName("Khoản vay");
  const clears = loanSheet.clearCount;
  const overview = { ...h.spreadsheet.getSheetByName("Tổng quan").cells };
  call(h.context, "installGoogleSyncInfrastructure()");
  assert.equal(loanSheet.cells["2,1"], "synthetic-loan");
  assert.equal(loanSheet.clearCount, clears);
  assert.equal(h.values.get("SYNC_CURSOR"), "v1");
  assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "COMPLETED");
  assert.deepEqual(h.spreadsheet.getSheetByName("Tổng quan").cells, overview);
  assert(!h.isLocked());
});

test("C127 missing tab forces a full fetch even when the source cursor has not changed", () => {
  const h = repairHarness();
  h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
  const result = call(h.context, "runGoogleSheetSync()");
  assert.equal(result.unchanged, false);
  assert.deepEqual(h.requests, ["https://sync.test/api/google-sync/export"]);
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "synthetic-loan");
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "COMPLETED");
  assert(!h.isLocked());
});

test("C127 header drift forces a full fetch instead of concealing a broken contract", () => {
  const h = repairHarness(); h.spreadsheet.getSheetByName("Khoản vay").cells["1,1"] = "wrong";
  assert.equal(call(h.context, "runGoogleSheetSync()").unchanged, false);
  assert.deepEqual(h.requests, ["https://sync.test/api/google-sync/export"]);
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["1,1"], "ID");
});

test("C127 repair API failure preserves success markers, blocks snapshots and recovers on full retry", () => {
  const h = repairHarness(); h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
  const workingFetch = h.context.UrlFetchApp.fetch;
  h.context.UrlFetchApp.fetch = () => ({ getResponseCode: () => 503 });
  assert.throws(() => call(h.context, "runGoogleSheetSync()"), /HTTP 503/);
  assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
  assert.equal(h.values.get("SYNC_CURSOR"), "v1");
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay"), null);
  assert.throws(() => call(h.context, "runWeeklySnapshot()"), /đồng bộ thành công/);
  assert(!h.isLocked());
  h.context.UrlFetchApp.fetch = workingFetch;
  assert.equal(call(h.context, "runGoogleSheetSync()").unchanged, false);
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "COMPLETED");
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "synthetic-loan");
});

test("C127 installer and header refresh keep repair pending until canonical data return", () => {
  for (const operation of ["installGoogleSyncInfrastructure()", "refreshGoogleSheetContract()"]) {
    const h = repairHarness(); h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
    call(h.context, operation);
    assert.equal(h.values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
    assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
    assert.throws(() => call(h.context, "runWeeklySnapshot()"), /đồng bộ thành công/);
    assert.equal(call(h.context, "runGoogleSheetSync()").unchanged, false);
    assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "synthetic-loan");
  }
});

test("C127 snapshot detects structural drift before creating a Drive copy", () => {
  const h = repairHarness(); h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
  assert.throws(() => call(h.context, "runWeeklySnapshot()"), /đồng bộ|đối chiếu/);
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
  assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
  assert(!h.isLocked());
});

test("C127 unchanged without a matching cursor never advances success", () => {
  for (const absentCursor of [false, true]) {
    const h = repairHarness();
    if (absentCursor) h.values.delete("SYNC_CURSOR");
    h.context.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ schemaVersion: 3, sourceVersion: absentCursor ? "v1" : "wrong-version", unchanged: true }) });
    assert.throws(() => call(h.context, "runGoogleSheetSync()"), /unchanged|đồng bộ/);
    assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
    assert.equal(h.values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
  }
});

test("C127 deletion during an incremental fetch is rejected and the next request repairs canonically", () => {
  const h = repairHarness(); const workingFetch = h.context.UrlFetchApp.fetch;
  h.context.UrlFetchApp.fetch = url => {
    const response = workingFetch(url);
    h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
    return response;
  };
  assert.throws(() => call(h.context, "runGoogleSheetSync()"), /unchanged/);
  assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
  assert.equal(h.values.get("SYNC_WRITE_STATE"), "IN_PROGRESS");
  h.context.UrlFetchApp.fetch = workingFetch;
  call(h.context, "runGoogleSheetSync()");
  assert.deepEqual(h.requests, ["https://sync.test/api/google-sync/export?cursor=v1", "https://sync.test/api/google-sync/export"]);
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "synthetic-loan");
});

test("C127 only canonical recovery re-enables weekly snapshots and duplicate-week protection", () => {
  const h = repairHarness(); let copies = 0;
  const folder = { getFiles: () => ({ hasNext: () => false }) };
  h.context.Utilities = { formatDate: (_date, _tz, pattern) => pattern.startsWith("YYYY") ? "2026-W48" : "2026-11-29" };
  h.context.DriveApp = { getFolderById: () => folder, getFileById: id => {
    assert.equal(id, "target"); return { makeCopy: () => { copies++; } };
  } };
  h.values.set("LAST_SNAPSHOT_WEEK", "2026-W48");
  h.spreadsheet.deleteSheet(h.spreadsheet.getSheetByName("Khoản vay"));
  assert.throws(() => call(h.context, "runWeeklySnapshot()"), /đối chiếu/);
  assert.equal(copies, 0);
  h.values.delete("LAST_SNAPSHOT_WEEK");
  call(h.context, "installGoogleSyncInfrastructure()");
  assert.throws(() => call(h.context, "runWeeklySnapshot()"), /đồng bộ thành công/);
  call(h.context, "runGoogleSheetSync()");
  assert.equal(call(h.context, "runWeeklySnapshot()").unchanged, false);
  assert.equal(copies, 1);
  assert.equal(call(h.context, "runWeeklySnapshot()").unchanged, true);
  assert.equal(copies, 1);
  assert(!h.isLocked());
});

test("C127 installer failures release the lock without clearing prior data or success markers", () => {
  const h = repairHarness(); h.context.ScriptApp.newTrigger = () => { throw new Error("synthetic trigger failure"); };
  assert.throws(() => call(h.context, "installGoogleSyncInfrastructure()"), /synthetic trigger failure/);
  assert.equal(h.spreadsheet.getSheetByName("Khoản vay").cells["2,1"], "synthetic-loan");
  assert.equal(h.values.get("SYNC_CURSOR"), "v1");
  assert.equal(h.values.get("LAST_SYNC_AT"), "prior-success");
  assert(!h.isLocked());
});

test("C136 reports completion only after commit and redacts sync failures", () => {
  const requests = [];
  const context = makeContext({
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>k==="OPS_HEARTBEAT_SECRET"?"fake".repeat(10):context.state})},
    UrlFetchApp:{fetch:(url,options)=>{
      assert.equal(url,"https://tindung.vercel.app/api/ops/heartbeat");
      assert.equal(options.followRedirects,false);
      requests.push(JSON.parse(options.payload));
      return {getResponseCode:()=>204};
    }},
  });
  context.synchronizeSheet_ = () => "synced";
  context.state = "IN_PROGRESS";
  assert.equal(context.runGoogleSheetSync(),"synced");
  assert.equal(requests.length,0);
  context.state = "COMPLETED";
  context.runGoogleSheetSync();
  context.synchronizeSheet_ = () => {throw new Error("source error");};
  assert.throws(()=>context.runGoogleSheetSync(),/source error/);
  assert.deepEqual(requests,[{kind:"google_sync",ok:true},{kind:"google_sync",ok:false,code:"SYNC_FAILED"}]);
});

test("C144 maps all 14 credit datasets, gates the v4 cycle table and still reads v3", () => {
  const c=makeContext();
  c.payload={schemaVersion:4,sourceVersion:"v4:demo",generatedAt:"2027-01-01T00:00:00Z",tables:emptyTables()};
  assert.throws(()=>call(c,"validatePayload_(payload)"),/interestCycleResets/);
  c.payload.schemaVersion=3;
  assert.equal(call(c,"validatePayload_(payload).schemaVersion"),3);
  c.payload.schemaVersion=4;
  const defs=JSON.parse(call(c,"JSON.stringify(SYNC_SHEETS)"));
  assert.equal(new Set(defs.map(x=>x.table)).size,14);
  c.payload.tables.interestCycleResets=[];
  assert.deepEqual(defs.map(x=>x.table).sort(), Object.keys(c.payload.tables).sort());
  for(const def of defs) {
    assert.deepEqual(def.fields, GOOGLE_SYNC_SELECTS[def.table].replaceAll("::text","").split(","));
    assert.equal(def.headers.length,def.fields.length);
    assert.equal(def.fields.length,def.types.length);
    c.payload.tables[def.table]=[Object.fromEntries(def.fields.map((key,i)=>[key,
      {date:"2027-01-01",datetime:"2026-12-31T17:00:00Z",rate:"6.5",money:"10000",integer:7}[def.types[i]]??def.table+"-"+key]))];
  }
  c.spreadsheet=new MockSpreadsheet();
  call(c,"applyPayloadToSpreadsheet_(spreadsheet,validatePayload_(payload))");
  for(const def of defs) {
    const sheet=c.spreadsheet.getSheetByName(def.name);
    assert.equal(sheet.getLastRow(),2);
    for(const [i,key] of def.fields.entries()) {
      const actual=sheet.cells["2,"+(i+1)];
      const value=c.payload.tables[def.table][0][key];
      assert.equal(sheet.cells["1,"+(i+1)],def.headers[i]);
      if(def.types[i].startsWith("date")) assert.equal(actual.toISOString(),"2026-12-31T17:00:00.000Z");
      else assert.equal(String(actual),String(value));
    }
  }
  delete c.payload.tables.interestCycleResets[0].loan_id;
  assert.throws(()=>call(c,"validatePayload_(payload)"),/interestCycleResets/);
  c.payload.scope="investments";
  assert.throws(()=>call(c,"validatePayload_(payload)"),/không hợp lệ/);
});

function investmentHarness() {
  const book=new MockSpreadsheet("investment-test");
  const props=new Map([["INVESTMENT_SYNC_SECRET","test".repeat(10)],["INVESTMENT_SHEET_ID",book.id]]);
  const file={ getOwner:()=>({getEmail:()=>"owner@example.test"}),getSharingAccess:()=>"private",
    getViewers:()=>[],getEditors:()=>[] };
  const sent=[];
  const payload={schemaVersion:4,scope:"investments",sourceVersion:"inv4:"+"a".repeat(32),
    generatedAt:"2027-01-01T00:00:00Z",unchanged:false,tables:{
      projects:[{id:"p",name:"=bad",funded:"9007199254740993",returned:"0",capital:"9007199254740993",
        allocated:"-9",received:"0",pending:"0",debt:"0",interest:"0",net:"0",roi:"0.00",xirr:null}],
      entries:[{id:"e",project:"p",project_name:"=bad",day:"2027-01-01",kind:"period",amount:"-9",
        until_day:"2027-01-01",rate:null,note:"=bad",reversed:false,target:null,created_at:"2027-01-01T00:00:00Z"}],
    }};
  let locked=false;
  const c=makeContext({
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)||"",setProperty:(k,v)=>props.set(k,v)})},
    SpreadsheetApp:{getActive:()=>book,flush(){}},
    DriveApp:{getFileById:()=>file,Access:{PRIVATE:"private"}},
    LockService:{getScriptLock:()=>({waitLock(){locked=true},releaseLock(){locked=false}})},
    UrlFetchApp:{fetch(url,options){assert(locked);sent.push({url,options});return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(payload)}}}
  });
  for(const d of call(c,"INVESTMENT_SHEETS"))book.insertSheet(d.name);
  return {c,props,book,payload,sent,file,run:()=>call(c,"runInvestmentSync()"),locked:()=>locked};
}

test("C144 private workbook uses independent key, protects formulas, preserves bigint and verifies cursor",()=>{
  const {props,book,payload,sent,run,locked}=investmentHarness();
  assert.equal(run().unchanged,false);
  assert.equal(locked(),false);
  assert.equal(sent[0].url,"https://tindung.vercel.app/api/google-sync/investments");
  assert.equal(sent[0].options.followRedirects,false);
  assert.deepEqual(Object.keys(sent[0].options.headers),["x-investment-sync-secret"]);
  assert.equal(props.has("SYNC_CURSOR"),false);
  assert.equal(book.sheets[0].cells["2,1"],"'=bad");
  assert.equal(book.sheets[0].cells["2,2"],"9007199254740993");
  assert.equal(book.sheets[1].cells["2,3"],"Kỳ lỗ");
  assert.equal(book.sheets[1].cells["2,4"],-9);
  assert.equal(book.sheets[1].cells["2,7"],"'=bad");
  payload.unchanged=true;delete payload.tables;
  assert.equal(run().unchanged,true);
  assert.match(sent[1].url,/cursor=inv4%3A/);
  payload.sourceVersion="wrong";
  assert.throws(run,/không khớp/);
  assert.equal(book.sheets[0].clearCount,1);
});

test("C144 rejects other workbooks, non-private Drive and incomplete data before clearing",()=>{
  const {file,book,props,payload,sent,run,locked}=investmentHarness();
  file.getViewers=()=>[{}];
  assert.throws(run,/chủ sở hữu/);file.getViewers=()=>[];
  props.set("INVESTMENT_SHEET_ID","credit");
  assert.throws(run,/Sai bảng/);props.set("INVESTMENT_SHEET_ID",book.id);
  assert.equal(sent.length,0);
  payload.scope="credit";assert.throws(run,/Sai nguồn/);
  payload.scope="investments";delete payload.tables.entries[0].amount;
  assert.throws(run,/không hợp lệ/);
  assert.equal(book.sheets[0].clearCount,0);assert.equal(locked(),false);
});

test("C144 incomplete writes force full investment refresh",()=>{
  const {book,props,payload,sent,run}=investmentHarness();
  run();
  const sheet=book.sheets[1], clear=sheet.clear;
  sheet.clear=()=>{throw Error("write failed")};
  payload.sourceVersion="inv4:"+"b".repeat(32);
  assert.throws(run,/write failed/);
  assert.equal(props.get("INVESTMENT_STATE"),"IN_PROGRESS");
  sheet.clear=clear;run();
  assert.doesNotMatch(sent.at(-1).url,/cursor/);
  assert.equal(props.get("INVESTMENT_STATE"),"COMPLETED");
});

test("C144 investment rechecks privacy after fetch even on an unchanged response",()=>{
  const {book,c,run,props,file,payload}=investmentHarness();
  run();
  const last=props.get("INVESTMENT_LAST_SYNC_AT");
  c.UrlFetchApp.fetch=()=>{
    file.getViewers=()=>[{}];
    return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({...payload,unchanged:true})};
  };
  assert.throws(run,/chủ sở hữu/);
  assert.equal(props.get("INVESTMENT_LAST_SYNC_AT"),last);
  assert.equal(book.sheets[0].clearCount,1);
});

test("C144 grows sheets, distinguishes zero from blank and rejects invalid inputs before clearing",()=>{
  const {book,payload,run,props}=investmentHarness();
  const entries=payload.tables.entries, item=entries[0];
  entries.push(...Array.from({length:1000},(_,i)=>({...item,id:String(i+1),amount:"0"})));
  run();
  assert.equal(book.sheets[1].getMaxRows(),1002);
  assert.equal(book.sheets[1].cells["1002,3"],"Kỳ hòa vốn");
  assert.equal(book.sheets[1].cells["1002,4"],0);
  assert.equal(book.sheets[1].cells["1002,6"],"");
  const cursor=props.get("INVESTMENT_CURSOR");
  payload.sourceVersion="inv4:"+"b".repeat(32);
  for (const [k,value] of [["rate","NaN"],["amount","=1+1"],["day","bad"]]) {
    const prev=item[k];item[k]=value;
    assert.throws(run,/không hợp lệ/);
    item[k]=prev;
    assert.equal(book.sheets[0].clearCount,1);
    assert.equal(props.get("INVESTMENT_CURSOR"),cursor);
  }
});

test("C144 invalid credit amounts never replace an earlier tab",()=>{
  const c=makeContext();
  c.spreadsheet=new MockSpreadsheet();
  const sheet=c.spreadsheet.insertSheet("Đối tác");
  c.payload={tables:emptyTables({transactions:[{amount_vnd:"=1+1"}]})};
  assert.throws(()=>call(c,"applyPayloadToSpreadsheet_(spreadsheet,payload)"),/không hợp lệ/);
  assert.equal(sheet.clearCount,0);
});
