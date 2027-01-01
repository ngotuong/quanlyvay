// This file runs in the private investment workbook only. No credit properties or handlers.
/** @type {SyncSheetDefinition[]} */
const INVESTMENT_SHEETS = [
  {
    name: "Tổng hợp dự án", table: "projects",
    headers: ["Dự án","Tổng đã góp (VND)","Đã thu hồi (VND)","Vốn đang đầu tư (VND)","Lãi/lỗ các kỳ (VND)",
      "Đã nhận (VND)","Chờ nhận (VND)","Dư nợ (VND)","Lãi vay đã trả (VND)","Lãi ròng thực nhận (VND)",
      "ROI đơn giản (%)","XIRR (%/năm)","ID dự án"],
    fields: ["name","funded","returned","capital","allocated","received","pending","debt","interest","net","roi","xirr","id"],
    types: ["text","money","money","money","money","money","money","money","money","money","rate","rate","text"],
  },
  {
    name: "Nhật ký đầu tư", table: "entries",
    headers: ["Dự án","Ngày","Nghiệp vụ","Số tiền (VND)","Đến ngày","Lãi suất (%/năm)","Ghi chú",
      "Đã đảo","ID giao dịch","ID dự án","ID liên kết","Ghi lúc"],
    fields: ["project_name","day","kind","amount","until_day","rate","note","reversed","id","project","target","created_at"],
    types: ["text","date","text","money","date","rate","text","text","text","text","text","datetime"],
  },
];

/** @type {Record<string,string>} */
const INVESTMENT_KINDS = {
  project:"Tạo dự án", fund:"Góp vốn", return:"Thu hồi vốn", period:"Kỳ chia lợi nhuận",
  receipt:"Nhận lợi nhuận", deposit_rate:"Lãi suất tiền gửi", loan_rate:"Lãi suất vay",
  borrow:"Vay ngân hàng", repay:"Trả gốc ngân hàng", interest:"Trả lãi ngân hàng", reverse:"Đảo giao dịch",
};

/** @param {GoogleAppsScript.Spreadsheet.Spreadsheet} book @param {string|null} id */
function verifyInvestmentBook_(book, id) {
  if (!id || book.getId() !== id || book.getSheets().length !== 2 ||
      INVESTMENT_SHEETS.some(d => !book.getSheetByName(d.name))) {
    throw new Error("Sai bảng đối chiếu Đầu tư.");
  }
  const file = DriveApp.getFileById(id);
  const owner = file.getOwner()?.getEmail();
  if (!owner || file.getSharingAccess() !== DriveApp.Access.PRIVATE ||
      file.getViewers().length || file.getEditors().some(user => user.getEmail() !== owner)) {
    throw new Error("Bảng Đầu tư phải thuộc riêng chủ sở hữu.");
  }
}

/** @param {*} payload */
function investmentRows_(payload) {
  if (payload?.scope !== "investments" || payload.schemaVersion !== 4 ||
      typeof payload.sourceVersion !== "string" || !/^inv4:[a-f0-9]{32}$/.test(payload.sourceVersion) ||
      !payload.tables || Object.keys(payload.tables).length !== 2 || payload.unchanged !== false ||
      !Number.isFinite(Date.parse(payload.generatedAt))) throw new Error("Sai nguồn Đầu tư.");
  return INVESTMENT_SHEETS.map(definition => {
    const records = payload.tables[definition.table];
    if (!Array.isArray(records)) throw new Error("Thiếu bảng Đầu tư.");
    const rows = records.map(/** @param {*} row */ row => {
      if (!row || definition.fields.some(key => !Object.prototype.hasOwnProperty.call(row,key)) ||
          !row.id || definition.types.some((type,i) => {
            const value = row[definition.fields[i]];
            return type === "money" && value !== null && (typeof value !== "string" || !/^-?\d+$/.test(value));
          })) throw new Error("Dòng Đầu tư không hợp lệ.");
      if (definition.table === "projects") return row;
      if (!Object.prototype.hasOwnProperty.call(INVESTMENT_KINDS,row.kind)) throw new Error("Sai loại giao dịch.");
      const kind = row.kind === "period" && row.amount === "0" ? "Kỳ hòa vốn" :
        row.kind === "period" && row.amount?.startsWith("-") ? "Kỳ lỗ" : INVESTMENT_KINDS[row.kind];
      return { ...row, kind, reversed: row.reversed ? "Có" : "Không" };
    });
    return buildSheetRows_(definition, rows);
  });
}

/** @param {GoogleAppsScript.Spreadsheet.Spreadsheet} book */
function hasInvestmentHeaders_(book) {
  return INVESTMENT_SHEETS.every(def => {
    const sheet = book.getSheetByName(def.name);
    const headers = sheet?.getRange(1,1,1,def.headers.length).getValues()[0];
    return def.headers.every((label,i) => headers?.[i] === label);
  });
}

function runInvestmentSync() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const book = SpreadsheetApp.getActive();
    const id = props.getProperty("INVESTMENT_SHEET_ID");
    verifyInvestmentBook_(book, id);
    const secret = props.getProperty("INVESTMENT_SYNC_SECRET")?.trim();
    if (!secret || secret.length < 32) throw new Error("Thiếu khóa riêng của Đầu tư.");
    const cursor = hasInvestmentHeaders_(book) && props.getProperty("INVESTMENT_STATE") === "COMPLETED"
      ? props.getProperty("INVESTMENT_CURSOR") : "";
    const url = "https://tindung.vercel.app/api/google-sync/investments" +
      (cursor ? "?cursor="+encodeURIComponent(cursor) : "");
    const res = UrlFetchApp.fetch(url, { headers: {"x-investment-sync-secret":secret},
      followRedirects:false, muteHttpExceptions:true });
    if (res.getResponseCode() !== 200) throw new Error("Không tải được dữ liệu Đầu tư.");
    const payload = JSON.parse(res.getContentText());
    if (payload.unchanged === true) {
      verifyInvestmentBook_(book, id);
      if (!cursor || payload.sourceVersion !== cursor || payload.schemaVersion !== 4 ||
          payload.scope !== "investments" || !hasInvestmentHeaders_(book))
        throw new Error("Phiên bản Đầu tư không khớp.");
    } else {
      const rows = investmentRows_(payload);
      verifyInvestmentBook_(book, id);
      props.setProperty("INVESTMENT_STATE","IN_PROGRESS");
      book.setSpreadsheetTimeZone("Asia/Ho_Chi_Minh");
      INVESTMENT_SHEETS.forEach((definition,i) => {
        const sheet = book.getSheetByName(definition.name);
        if (!sheet) throw new Error("Thiếu tab Đầu tư.");
        replaceSheetRows_(sheet,definition,rows[i]);
      });
      SpreadsheetApp.flush();
      props.setProperty("INVESTMENT_CURSOR",payload.sourceVersion);
      props.setProperty("INVESTMENT_STATE","COMPLETED");
    }
    props.setProperty("INVESTMENT_LAST_SYNC_AT",new Date().toISOString());
    return {unchanged:payload.unchanged};
  } finally { lock.releaseLock(); }
}
