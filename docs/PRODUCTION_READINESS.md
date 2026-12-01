# Production readiness — nguồn kiểm chứng hiện hành

Tệp này là bản đồ bằng chứng đã nghiệm thu, không phải một lần audit hoặc smoke remote mới.
Deployment/rollback và công việc đang chờ chỉ lấy từ [Project Context](../PROJECT_CONTEXT.md).
Báo cáo C59 trước đây được giữ tại [archive](history/production-readiness-c59.md); các kết luận
về SHA, migration, GitHub private hoặc deployment C59 không được dùng làm trạng thái hiện nay.

| Phạm vi | Bằng chứng gần nhất liên quan |
| --- | --- |
| Audit frontend/backend và luồng tài chính | [C125](audit-c125/report.md) |
| Quyền/idempotency và Auth/session | [C123](integrity-c123/report.md), [C124](security-c124/report.md) |
| Backup snapshot nhất quán và restore rehearsal | [C128](backup-c128/report.md) |
| Apps Script/Sheet bảo toàn workbook | [C129](sync-c129/report.md) |
| Secret rotation, rollback mới, Auth/runtime/Sync hậu kiểm | [C130](rotation-c130/report.md) |
| Tối ưu Dashboard và phần nghiệm thu iPhone được miễn | [C100](dashboard-c100/report.md) |
| Quy trình phát hành và gate | [CI](CI.md), [Preview runbook](VERCEL_PREVIEW_RUNBOOK.md) |

Đọc giới hạn trong từng báo cáo; không suy việc PASS một checkpoint thành bảo đảm mọi môi
trường hoặc thời điểm đều an toàn. Khi có yêu cầu audit/phát hành mới, lập phạm vi kiểm chứng
cho yêu cầu đó thay vì chạy lại thao tác trong lịch sử.
