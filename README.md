# TestAgent4 — Trung Tâm Kiểm Thử 16 Nguyên Nhân Gốc & Đầy Đủ Actions Kubernetes

`testagent4` là hệ thống kiểm thử web độc lập nâng cấp từ `testagent3` (giữ nguyên toàn bộ `testagent3` ở NodePort `30895` / `30896` không bị ảnh hưởng), triển khai song song trong namespace `test-lab` trên các cổng riêng:

- **`testagent4-store-app` (Target App)**: Service `testagent4-store-service:8080`, NodePort **`30897`**
- **`testagent4-console-app` (Test Console UI & Runner)**: Service `testagent4-console-service:8080`, NodePort **`30898`**

Console cho phép chọn **Thời gian chạy** (`5s - 600s`) và **4 Mức độ** (`Nhẹ`, `Vừa`, `Nặng`, `Cực Đại`) cho cả trình tạo tải tự do, từng ca kiểm thử nguyên nhân gốc và từng Action riêng lẻ, đồng thời có thể chuyển mục tiêu sang `ecommerce-store-service:8080` (`testagent3`).

---

## 1. Bao Phủ Đầy Đủ 16 Nguyên Nhân Gốc (4 Nhóm · 25 Kịch Bản)

| Nhóm | Root Cause Code | Số Ca | Mô Tả Kiểm Thử Thực Tế |
| :--- | :--- | :---: | :--- |
| **Nhóm 1: Tài Nguyên & Phần Cứng** | `memory_exhaustion` | 2 | Leak RAM heap từ từ (>=90%) & ép cgroup OOMKilled (Exit 137) |
| | `storage_exhaustion` | 1 | Ghi file rác an toàn vào `emptyDir` (`/tmp`, giới hạn 128Mi) đẩy đĩa >=90% |
| | `cpu_saturation` | 1 | Đốt CPU qua `/api/search/heavy` gây nghẽn CFS throttling (>=90%) |
| | `traffic_overload` | 2 | Bão đặt hàng hợp lệ 100% HTTP 201 & HTTP Flood flash sale |
| | `database_cache_utilization` | 1 | Kích tải MongoDB + trạng thái WiredTiger Cache 95.4% (0 OOM, `NO_ACTION`) |
| **Nhóm 2: Vòng Đời Pod & K8s** | `unstable_pod` | 2 | Sập ExitCode 1 đơn lẻ & rollout `v1.2.2-crash` tạo CrashLoopBackOff |
| | `insufficient_replicas` | 1 | Scale desired=3 và tắt `/readiness` khiến `available_replicas < desired_replicas` |
| | `scheduling_failure` | 1 | Tạo pod `testagent4-pending-test` đòi `32 CPU / 64Gi RAM` sinh `FailedScheduling` |
| | `deployment_failure` | 2 | Rollout `v1.2.1-faulty` lỗi 5xx & image hỏng `v9.9.9-corrupted` (`ImagePullBackOff`) |
| | `probe_configuration_error` | 1 | Patch `livenessProbe.timeoutSeconds=1` + `/health` delay `1400ms` (app vẫn UP 200) |
| **Nhóm 3: Ứng Dụng & Mạng** | `application_failure` | 2 | Đột biến HTTP 500 & bão HTTP 502/503 vượt 5% |
| | `service_degradation` | 1 | Chèn độ trễ I/O `500ms - 5000ms` vượt SLO khi CPU vẫn thấp |
| | `dependency_failure` | 2 | Mở socket tới cổng đóng 29999 (`ECONNREFUSED`) & DNS lỗi (`ENOTFOUND`) |
| | `network_degradation` | 2 | Suy giảm mạng CNI / packet loss HTTP 504 + flood brute-force IP `203.0.113.50` |
| **Nhóm 4: Tối Ưu & Bảo Vệ** | `underutilized` | 1 | Scale lên 4 Replicas và đưa tải về 0 để kiểm thử gợi ý thu hẹp quy mô |
| | `unknown` | 3 | SIGKILL Exit 137 không OOM, Probe fail thoáng qua & bão đa lỗi phối hợp |

---

## 2. Trang Đầy Đủ 22 Actions (11 K8s Self-Healing + 11 Chaos / Lifecycle)

- **Phần A — 11 Self-Healing K8s Actions (`self_healing_k8s`):**
  `RESTART_POD`, `REPLACE_POD`, `RESTART_DEPLOYMENT`, `SCALE_REPLICAS`, `ROLLBACK_DEPLOYMENT`, `CLEANUP_STORAGE`, `ADJUST_RESOURCE_LIMITS`, `DRAIN_NODE` (có Single-Node Guard an toàn), `TEMPORARY_IP_BLOCK`, `UNBLOCK_IP`, `NO_ACTION`.
- **Phần B — 11 Chaos, Tải & Vòng Đời (`chaos_lifecycle`):**
  `HTTP_FLOOD`, `CPU_BURNER`, `LEGIT_ORDER_SURGE`, `MEMORY_LEAK`, `RESET_RAM`, `FILL_DISK`, `SLOW_LATENCY`, `MALFORMED_500`, `DB_FAILOVER`, `VERIFY_TRAFFIC`, `CLEANUP_ALL_ARTIFACTS`.

---

## 3. Triển Khai Nhanh Trên Minikube

```powershell
powershell -ExecutionPolicy Bypass -File D:\NCKH\testagent4\k8s\deploy.ps1
```

Truy cập trên máy cục bộ (hoặc `minikube service ... -n test-lab --url`):
- **Web Console TestAgent4:** `http://localhost:30898`
- **Target Store App TestAgent4:** `http://localhost:30897`

Dọn sạch hoặc gỡ triển khai khi không dùng:
```powershell
powershell -ExecutionPolicy Bypass -File D:\NCKH\testagent4\k8s\cleanup.ps1
```

## 4. Chạy Tự Động Qua Python CLI

```bash
python D:\NCKH\testagent4\test_all_scenarios.py --mode all --duration 10 --intensity medium --cleanup
python D:\NCKH\testagent4\test_all_scenarios.py --mode self_healing --intensity high
python D:\NCKH\testagent4\test_all_scenarios.py --id G2_PROBE_CONFIG_TIGHT --duration 15
```
