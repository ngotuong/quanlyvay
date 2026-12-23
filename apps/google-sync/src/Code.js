function onOpen() {
  SpreadsheetApp.getUi().createMenu("Quản Lý Vay")
    .addItem("Đồng bộ ngay", "runGoogleSheetSync")
    .addItem("Đồng bộ đầy đủ", "runGoogleSheetFullSync")
    .addItem("Tạo snapshot tuần", "runWeeklySnapshot")
    .addToUi();
}

/**
 * Owner-only remote setup entry point. Secrets are stored in Script Properties and never returned.
 * @param {string} apiUrl
 * @param {string} apiSecret
 * @param {string} protectionBypassSecret
 */
function configureGoogleSync(apiUrl, apiSecret, protectionBypassSecret) {
  const normalizedUrl = String(apiUrl || "").trim().replace(/\/+$/, "");
  const normalizedBypassSecret = String(protectionBypassSecret || "").trim();
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(normalizedUrl)) throw new Error("SYNC_API_URL phải là HTTPS origin hợp lệ.");
  if (String(apiSecret || "").length < 16) throw new Error("SYNC_API_SECRET không hợp lệ.");
  if (normalizedBypassSecret && normalizedBypassSecret.length < 16) throw new Error("VERCEL_PROTECTION_BYPASS_SECRET không hợp lệ.");
  const properties = PropertiesService.getScriptProperties();
  properties.setProperties({
    SYNC_API_URL: normalizedUrl,
    SYNC_API_SECRET: String(apiSecret),
  });
  if (normalizedBypassSecret) properties.setProperty("VERCEL_PROTECTION_BYPASS_SECRET", normalizedBypassSecret);
  else properties.deleteProperty("VERCEL_PROTECTION_BYPASS_SECRET");
  return {
    syncApiUrl: normalizedUrl,
    syncApiSecretConfigured: true,
    protectionBypassConfigured: Boolean(normalizedBypassSecret),
  };
}

function getGoogleSyncStatus() {
  const properties = PropertiesService.getScriptProperties();
  return {
    syncApiUrl: properties.getProperty("SYNC_API_URL") || "",
    syncApiSecretConfigured: Boolean(properties.getProperty("SYNC_API_SECRET")),
    protectionBypassConfigured: Boolean(properties.getProperty("VERCEL_PROTECTION_BYPASS_SECRET")),
    syncCursor: properties.getProperty("SYNC_CURSOR") || "",
    lastSyncAt: properties.getProperty("LAST_SYNC_AT") || "",
    triggerHandlers: ScriptApp.getProjectTriggers().map(function (trigger) { return trigger.getHandlerFunction(); }).sort(),
  };
}

/**
 * One-time, idempotent setup for the bound reconciliation workbook.
 * Creates only local Google resources; it never writes to Supabase.
 */
function installGoogleSyncInfrastructure() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
  const spreadsheet = SpreadsheetApp.getActive();
  const properties = PropertiesService.getScriptProperties();
  const initialSheets = spreadsheet.getSheets();
  const placeholder = initialSheets.length === 1 &&
    SYNC_SHEETS.every(function (definition) { return definition.name !== initialSheets[0].getName(); }) &&
    initialSheets[0].getName() !== "Tổng quan" && initialSheets[0].getDataRange().isBlank()
    ? initialSheets[0] : null;

  // Inspect before repairing headers/tabs: structural repair is not a canonical sync.
  if (!hasSpreadsheetContract_(spreadsheet)) properties.setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
  ensureSpreadsheetContract_(spreadsheet);
  SYNC_SHEETS.forEach(function (definition) {
    const sheet = spreadsheet.getSheetByName(definition.name);
    if (sheet) formatDataSheet_(sheet, definition, Math.max(0, sheet.getLastRow() - 1));
  });
  if (!spreadsheet.getSheetByName("Tổng quan")) {
    writeOverview_(spreadsheet, { sourceVersion: "not-synced", generatedAt: new Date().toISOString(), tables: {} });
  }
  if (placeholder) spreadsheet.deleteSheet(placeholder);

  let folderId = properties.getProperty("BACKUP_FOLDER_ID");
  if (!folderId) {
    const folder = DriveApp.createFolder(BACKUP_FOLDER_NAME);
    folderId = folder.getId();
    properties.setProperty("BACKUP_FOLDER_ID", folderId);
  }

  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (MANAGED_TRIGGER_HANDLERS.indexOf(trigger.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(trigger);
  });
  const syncReady = Boolean(properties.getProperty("SYNC_API_URL") && properties.getProperty("SYNC_API_SECRET"));
  if (syncReady) ScriptApp.newTrigger("runGoogleSheetSync").timeBased().everyHours(1).create();
  ScriptApp.newTrigger("runWeeklySnapshot").timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(2).create();

  return {
    spreadsheetId: spreadsheet.getId(),
    backupFolderId: folderId,
    triggerCount: syncReady ? 2 : 1,
    syncTriggerInstalled: syncReady,
  };
  } finally { lock.releaseLock(); }
}

/** @param {boolean=} forceFull */
function runGoogleSheetSync(forceFull) {
  try {
    const result = synchronizeSheet_(forceFull);
    reportSyncHeartbeat_(true);
    return result;
  } catch (error) {
    reportSyncHeartbeat_(false);
    throw error;
  }
}

/** @param {boolean} ok */
function reportSyncHeartbeat_(ok) {
  try {
    const properties = PropertiesService.getScriptProperties();
    const token = properties.getProperty("OPS_HEARTBEAT_SECRET");
    if (!token || token.length < 32) return;
    if (ok && properties.getProperty("SYNC_WRITE_STATE") !== "COMPLETED") return;
    const response = UrlFetchApp.fetch("https://tindung.vercel.app/api/ops/heartbeat", {
      method: "post", contentType: "application/json", followRedirects: false, muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + token },
      payload: JSON.stringify(ok ? {kind:"google_sync",ok:true} : {kind:"google_sync",ok:false,code:"SYNC_FAILED"}),
    });
    if (response.getResponseCode() !== 204) console.warn("OPS_HEARTBEAT_UNAVAILABLE");
  } catch {
    console.warn("OPS_HEARTBEAT_UNAVAILABLE");
  }
}

/** @param {boolean | GoogleAppsScript.Events.TimeDriven} [forceFull] */
function synchronizeSheet_(forceFull) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const properties = PropertiesService.getScriptProperties();
    if (forceFull === true) properties.deleteProperty("SYNC_CURSOR");
    const spreadsheet = SpreadsheetApp.getActive();
    if (forceFull === true || !hasSpreadsheetContract_(spreadsheet)) {
      // Persist before fetching so an API failure cannot leave a broken workbook snapshot-ready.
      properties.setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
    }
    const baseUrl = properties.getProperty("SYNC_API_URL");
    const secret = properties.getProperty("SYNC_API_SECRET");
    const protectionBypass = properties.getProperty("VERCEL_PROTECTION_BYPASS_SECRET");
    if (!baseUrl || !secret) throw new Error("Thiếu SYNC_API_URL hoặc SYNC_API_SECRET trong Script Properties.");
    const cursor = properties.getProperty("SYNC_WRITE_STATE") === "IN_PROGRESS" ? "" : properties.getProperty("SYNC_CURSOR") || "";
    /** @type {Record<string, string>} */
    const headers = { "x-sync-secret": secret };
    if (protectionBypass) headers["x-vercel-protection-bypass"] = protectionBypass;
    const response = UrlFetchApp.fetch(buildExportUrl_(baseUrl, cursor), {
      method: "get",
      headers: headers,
      muteHttpExceptions: true,
    });
    if (response.getResponseCode() !== 200) throw new Error("Export API trả về HTTP " + response.getResponseCode() + ".");
    const payload = validatePayload_(JSON.parse(response.getContentText()));
    if (payload.unchanged) {
      // Reject unchanged for a full/repair request and recheck drift introduced during the fetch.
      if (!cursor || payload.sourceVersion !== cursor || !hasSpreadsheetContract_(spreadsheet)) {
        properties.setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
        throw new Error("Phản hồi unchanged không xác nhận được bản đối chiếu. Cần đồng bộ đầy đủ.");
      }
      spreadsheet.setSpreadsheetTimeZone(SYNC_TIME_ZONE);
      properties.setProperty("LAST_SYNC_AT", new Date().toISOString());
      properties.setProperty("SYNC_WRITE_STATE", "COMPLETED");
      return { unchanged: true, sourceVersion: payload.sourceVersion };
    }
    properties.setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
    applyPayloadToSpreadsheet_(spreadsheet, payload);
    properties.setProperty("SYNC_CURSOR", payload.sourceVersion);
    properties.setProperty("LAST_SYNC_AT", new Date().toISOString());
    properties.setProperty("SYNC_WRITE_STATE", "COMPLETED");
    return { unchanged: false, sourceVersion: payload.sourceVersion };
  } finally {
    lock.releaseLock();
  }
}

/** Structural checks only; no content hash or financial data comparison. @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet */
function hasSpreadsheetContract_(spreadsheet) {
  return Boolean(spreadsheet.getSheetByName("Tổng quan")) && SYNC_SHEETS.every(function (definition) {
    const sheet = spreadsheet.getSheetByName(definition.name);
    if (!sheet) return false;
    const headers = sheet.getRange(1, 1, 1, definition.headers.length).getValues()[0];
    return definition.headers.every(function (header, index) { return headers[index] === header; });
  });
}

/** @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet */
function ensureSpreadsheetContract_(spreadsheet) {
  spreadsheet.setSpreadsheetTimeZone(SYNC_TIME_ZONE);
  SYNC_SHEETS.forEach(function (definition) {
    const sheet = spreadsheet.getSheetByName(definition.name) || spreadsheet.insertSheet(definition.name);
    sheet.getRange(1, 1, 1, definition.headers.length).setValues([definition.headers]);
  });
}

function refreshGoogleSheetContract() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const spreadsheet = SpreadsheetApp.getActive();
    if (!hasSpreadsheetContract_(spreadsheet)) {
      PropertiesService.getScriptProperties().setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
    }
    ensureSpreadsheetContract_(spreadsheet);
    return { timeZone: spreadsheet.getSpreadsheetTimeZone(), sheetCount: SYNC_SHEETS.length };
  } finally { lock.releaseLock(); }
}

function runGoogleSheetFullSync() {
  return runGoogleSheetSync(true);
}

/** @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet @param {*} payload */
function applyPayloadToSpreadsheet_(spreadsheet, payload) {
  ensureSpreadsheetContract_(spreadsheet);
  SYNC_SHEETS.forEach(function (definition) {
    const sheet = spreadsheet.getSheetByName(definition.name) || spreadsheet.insertSheet(definition.name);
    const rows = buildSheetRows_(definition, payload.tables[definition.table] || []);
    sheet.clear();
    sheet.getRange(1, 1, 1, definition.headers.length).setValues([definition.headers]);
    if (rows.length) sheet.getRange(2, 1, rows.length, definition.headers.length).setValues(rows);
    formatDataSheet_(sheet, definition, rows.length);
  });
  writeOverview_(spreadsheet, payload);
}

/** @param {GoogleAppsScript.Spreadsheet.Sheet} sheet @param {SyncSheetDefinition} definition @param {number} rowCount */
function formatDataSheet_(sheet, definition, rowCount) {
  const existingFilter = sheet.getFilter();
  if (existingFilter) existingFilter.remove();
  sheet.setFrozenRows(1);
  sheet.setHiddenGridlines(true);
  sheet.getRange(1, 1, 1, definition.headers.length).setBackground("#164E63").setFontColor("#FFFFFF").setFontWeight("bold").setWrap(true);
  definition.types.forEach(function (type, index) {
    if (!rowCount) return;
    const range = sheet.getRange(2, index + 1, rowCount, 1);
    if (type === "money" || type === "integer") range.setNumberFormat("#,##0;[Red](#,##0);-");
    if (type === "rate") range.setNumberFormat("0.0000000000");
    if (type === "date") range.setNumberFormat("yyyy-mm-dd");
    if (type === "datetime") range.setNumberFormat("yyyy-mm-dd hh:mm:ss");
    if (type === "text") range.setNumberFormat("@");
  });
  sheet.autoResizeColumns(1, definition.headers.length);
  /** @type {Record<string, number>} */
  const minimumWidths = { text: 150, money: 120, integer: 100, rate: 120, date: 105, datetime: 165 };
  definition.types.forEach(function (type, index) {
    sheet.setColumnWidth(index + 1, Math.max(sheet.getColumnWidth(index + 1), minimumWidths[type] || 100));
  });
  sheet.getRange(1, 1, Math.max(rowCount + 1, 1), definition.headers.length).createFilter();
}

/** @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet @param {*} payload */
function writeOverview_(spreadsheet, payload) {
  const sheet = spreadsheet.getSheetByName("Tổng quan") || spreadsheet.insertSheet("Tổng quan", 0);
  sheet.clear();
  const rows = [["QUẢN LÝ VAY — BẢN ĐỐI CHIẾU", ""], ["Nguồn chuẩn", "Supabase (Sheet chỉ đọc/đối chiếu)"], ["Phiên bản nguồn", payload.sourceVersion], ["Xuất lúc", new Date(payload.generatedAt)], ["Số tab dữ liệu", SYNC_SHEETS.length]];
  SYNC_SHEETS.forEach(function (definition) { rows.push([definition.name, (payload.tables[definition.table] || []).length]); });
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  sheet.getRange("A1:B1").merge().setBackground("#164E63").setFontColor("#FFFFFF").setFontWeight("bold").setFontSize(16);
  sheet.getRange(2, 1, rows.length - 1, 1).setFontWeight("bold");
  sheet.getRange("B4").setNumberFormat("yyyy-mm-dd hh:mm:ss");
  sheet.setColumnWidth(1, 190); sheet.setColumnWidth(2, 360); sheet.setHiddenGridlines(true); sheet.setFrozenRows(1);
}

function runWeeklySnapshot() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty("LAST_SYNC_AT") || !properties.getProperty("SYNC_CURSOR") || properties.getProperty("SYNC_WRITE_STATE") === "IN_PROGRESS") {
    throw new Error("Cần đồng bộ thành công trước khi tạo snapshot.");
  }
  const spreadsheet = SpreadsheetApp.getActive();
  if (!hasSpreadsheetContract_(spreadsheet)) {
    properties.setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
    throw new Error("Bản đối chiếu thiếu tab hoặc sai header. Cần đồng bộ đầy đủ trước khi tạo snapshot.");
  }
  const folderId = properties.getProperty("BACKUP_FOLDER_ID");
  if (!folderId) throw new Error("Thiếu BACKUP_FOLDER_ID trong Script Properties.");
  const now = new Date();
  const weekKey = Utilities.formatDate(now, SYNC_TIME_ZONE, "YYYY-'W'ww");
  if (properties.getProperty("LAST_SNAPSHOT_WEEK") === weekKey) return { unchanged: true, weekKey: weekKey };
  const folder = DriveApp.getFolderById(folderId);
  const name = SNAPSHOT_PREFIX + Utilities.formatDate(now, SYNC_TIME_ZONE, "yyyy-MM-dd");
  DriveApp.getFileById(spreadsheet.getId()).makeCopy(name, folder);
  purgeOldSnapshots_(folder);
  properties.setProperty("LAST_SNAPSHOT_WEEK", weekKey);
  return { unchanged: false, weekKey: weekKey };
  } finally { lock.releaseLock(); }
}

/** @param {GoogleAppsScript.Drive.Folder} folder */
function purgeOldSnapshots_(folder) {
  const files = folder.getFiles();
  /** @type {{id:string, createdAt:GoogleAppsScript.Base.Date}[]} */
  const snapshots = [];
  while (files.hasNext()) {
    const file = files.next();
    if (file.getName().indexOf(SNAPSHOT_PREFIX) === 0) snapshots.push({ id: file.getId(), createdAt: file.getDateCreated() });
  }
  selectSnapshotIdsToTrash_(snapshots, SNAPSHOT_RETENTION).forEach(function (id) { DriveApp.getFileById(id).setTrashed(true); });
}

/** Restore snapshot data into the active comparison workbook. Never writes to Supabase. @param {string} snapshotSpreadsheetId */
function restoreSnapshotById(snapshotSpreadsheetId) {
  if (!snapshotSpreadsheetId) throw new Error("Cần snapshotSpreadsheetId.");
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
  PropertiesService.getScriptProperties().setProperty("SYNC_WRITE_STATE", "IN_PROGRESS");
  const source = SpreadsheetApp.openById(snapshotSpreadsheetId);
  const target = SpreadsheetApp.getActive();
  source.getSheets().forEach(function (sourceSheet) {
    const targetSheet = target.getSheetByName(sourceSheet.getName()) || target.insertSheet(sourceSheet.getName());
    const values = sourceSheet.getDataRange().getValues();
    targetSheet.clear();
    if (values.length && values[0].length) targetSheet.getRange(1, 1, values.length, values[0].length).setValues(values);
  });
  PropertiesService.getScriptProperties().deleteProperty("SYNC_CURSOR");
  return { restoredFrom: snapshotSpreadsheetId, sheetCount: source.getSheets().length };
  } finally { lock.releaseLock(); }
}
