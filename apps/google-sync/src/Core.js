/** @param {*} payload */
function validatePayload_(payload) {
  if (!payload || ![3,4].includes(payload.schemaVersion) || payload.scope !== undefined || typeof payload.sourceVersion !== "string" || !payload.sourceVersion.trim()) {
    throw new Error("Payload đồng bộ không hợp lệ.");
  }
  if (payload.unchanged) return payload;
  if (!payload.tables || typeof payload.tables !== "object" || Array.isArray(payload.tables)) {
    throw new Error("Payload thiếu dữ liệu bảng.");
  }
  if (typeof payload.generatedAt !== "string" || !payload.generatedAt || Number.isNaN(Date.parse(payload.generatedAt))) {
    throw new Error("Payload có thời điểm xuất không hợp lệ.");
  }
  SYNC_SHEETS.forEach(function (definition) {
    const records = payload.tables[definition.table];
    // Older v3 deployments may not yet send cycle resets.
    if (payload.schemaVersion === 3 && definition.table === "interestCycleResets" && records === undefined) return;
    if (!Array.isArray(records) || records.some(function (record) {
      return !record || typeof record !== "object" || Array.isArray(record) ||
        (payload.schemaVersion === 4 && definition.fields.some(key => !Object.prototype.hasOwnProperty.call(record,key)));
    })) {
      throw new Error("Payload bảng " + definition.table + " không hợp lệ.");
    }
  });
  return payload;
}

/** @param {string} baseUrl @param {string} cursor */
function buildExportUrl_(baseUrl, cursor) {
  const clean = baseUrl.replace(/\/$/, "");
  return clean + "/api/google-sync/export" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
}

/** @param {{id:string, createdAt:{getTime: function(): number}}[]} snapshots @param {number} retention */
function selectSnapshotIdsToTrash_(snapshots, retention) {
  return snapshots.slice().sort(function (a, b) { return b.createdAt.getTime() - a.createdAt.getTime(); }).slice(retention).map(function (item) { return item.id; });
}
