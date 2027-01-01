/** @typedef {{name:string, table:string, headers:string[], fields:string[], types:string[]}} SyncSheetDefinition */

/** @param {*} value @param {string} type @returns {*} */
function normalizeCell_(value, type) {
  if (value === null || value === undefined) return "";
  if (type === "integer" || type === "rate") {
    if (!/^-?\d+(?:\.\d+)?$/.test(String(value)) || !Number.isFinite(Number(value)) ||
        (type === "integer" && !Number.isSafeInteger(Number(value)))) throw new Error("Dữ liệu số không hợp lệ.");
    return Number(value);
  }
  if (type === "money") {
    if (!/^-?\d+$/.test(String(value)) || (typeof value === "number" && !Number.isSafeInteger(value))) {
      throw new Error("Số tiền đối chiếu không hợp lệ.");
    }
    const amount = Number(value);
    return Number.isSafeInteger(amount) && Math.abs(amount) < 1e15 ? amount : String(value);
  }
  if (type === "date" || type === "datetime") {
    const date = new Date(type === "date" ? String(value).slice(0, 10) + "T00:00:00+07:00" : String(value));
    if (!Number.isFinite(date.getTime())) throw new Error("Ngày đối chiếu không hợp lệ.");
    return date;
  }
  const text = String(value);
  return type === "text" && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

/** @param {SyncSheetDefinition} definition @param {Record<string, *>[]} records */
function buildSheetRows_(definition, records) {
  return records.map(function (record) {
    return definition.fields.map(function (field, index) {
      return normalizeCell_(record[field], definition.types[index]);
    });
  });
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
    if (type === "money" || type === "integer") range.setNumberFormat("#,##0;[Red](#,##0);0");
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


/** @param {GoogleAppsScript.Spreadsheet.Sheet} sheet @param {SyncSheetDefinition} definition @param {any[][]} rows */
function replaceSheetRows_(sheet, definition, rows) {
  const needed = rows.length + 1;
  const available = sheet.getMaxRows();
  if (available < needed) sheet.insertRowsAfter(available, needed - available);
  sheet.clear();
  sheet.getRange(1, 1, 1, definition.headers.length).setValues([definition.headers]);
  if (rows.length) {
    definition.types.forEach(function (type, index) {
      if (type === "text") sheet.getRange(2, index + 1, rows.length, 1).setNumberFormat("@");
      if (type === "money") {
        // Sheets infers numbers from long digit strings unless the cell is text before setValues.
        rows.forEach((row, i) => {
          if (typeof row[index] === "string" && row[index]) sheet.getRange(i + 2, index + 1).setNumberFormat("@");
        });
      }
    });
    sheet.getRange(2, 1, rows.length, definition.headers.length).setValues(rows);
  }
  formatDataSheet_(sheet, definition, rows.length);
}
