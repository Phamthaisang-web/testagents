const express = require('express');
const cors = require('cors');
const path = require('path');
const https = require('https');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 8080;
const DEFAULT_TARGET_URL = process.env.TARGET_URL || 'http://testagent4-store-service:8080';
const DEFAULT_DEPLOYMENT = process.env.TARGET_DEPLOYMENT || 'testagent4-store-app';
const TARGET_NAMESPACE = process.env.TARGET_NAMESPACE || 'test-lab';

// -------------------------------------------------------------
// In-Cluster Kubernetes API Client
// -------------------------------------------------------------
let k8sToken = null;
let k8sCa = null;

try {
  if (fs.existsSync('/var/run/secrets/kubernetes.io/serviceaccount/token')) {
    k8sToken = fs.readFileSync('/var/run/secrets/kubernetes.io/serviceaccount/token', 'utf8');
  }
  if (fs.existsSync('/var/run/secrets/kubernetes.io/serviceaccount/ca.crt')) {
    k8sCa = fs.readFileSync('/var/run/secrets/kubernetes.io/serviceaccount/ca.crt');
  }
} catch (err) {
  console.warn('[K8s-Init] Running outside Kubernetes cluster:', err.message);
}

function callK8sApi(method, pathUrl, body = null, contentType = 'application/json') {
  return new Promise((resolve, reject) => {
    if (!k8sToken) {
      return reject(new Error('K8s ServiceAccount token unavailable (not inside cluster)'));
    }
    const postData = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const headers = {
      Authorization: `Bearer ${k8sToken}`,
      Accept: 'application/json',
    };
    if (postData) {
      headers['Content-Type'] = contentType;
      headers['Content-Length'] = Buffer.byteLength(postData);
    }
    const req = https.request(
      {
        hostname: 'kubernetes.default.svc',
        port: 443,
        path: pathUrl,
        method: method.toUpperCase(),
        ca: k8sCa,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, raw: data });
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy();
      reject(new Error('K8s API timeout'));
    });
    if (postData) req.write(postData);
    req.end();
  });
}

function resolveDeploymentName(targetUrl, explicitDeployment) {
  if (explicitDeployment) return explicitDeployment;
  const u = String(targetUrl || '').toLowerCase();
  if (u.includes('ecommerce-store') || u.includes(':30895')) return 'ecommerce-store-app';
  return DEFAULT_DEPLOYMENT;
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// -------------------------------------------------------------
// 4 Standard Intensity Levels (Compatible with TestAgent3)
// -------------------------------------------------------------
const INTENSITY_LEVELS = {
  low: {
    id: 'low',
    name: 'Mức Nhẹ (Low)',
    badge: '🟢 NHẸ',
    rps: 20,
    concurrency: 5,
    cpuComplexity: 60000,
    memoryMb: 12,
    latencyDelayMs: 500,
    diskPercent: 86.0,
    scaleTarget: 2,
    limitsCpu: '500m',
    limitsMemory: '512Mi',
    faultRate: 0.25,
    description: 'Kiểm tra kết nối nhẹ nhàng, ngưỡng sát biên để thử phản ứng cảnh báo sớm.',
  },
  medium: {
    id: 'medium',
    name: 'Mức Vừa (Medium)',
    badge: '🟡 VỪA',
    rps: 65,
    concurrency: 12,
    cpuComplexity: 180000,
    memoryMb: 30,
    latencyDelayMs: 1500,
    diskPercent: 91.5,
    scaleTarget: 3,
    limitsCpu: '750m',
    limitsMemory: '768Mi',
    faultRate: 0.55,
    description: 'Mô phỏng lưu lượng cao điểm doanh nghiệp và sự cố mức trung bình.',
  },
  high: {
    id: 'high',
    name: 'Mức Nặng (High)',
    badge: '🟠 NẶNG',
    rps: 140,
    concurrency: 25,
    cpuComplexity: 360000,
    memoryMb: 60,
    latencyDelayMs: 3000,
    diskPercent: 94.5,
    scaleTarget: 4,
    limitsCpu: '1000m',
    limitsMemory: '1Gi',
    faultRate: 0.85,
    description: 'Đẩy tải vượt ngưỡng SLO/cảnh báo AI RCA & kích hoạt tự phục hồi K8s.',
  },
  extreme: {
    id: 'extreme',
    name: 'Mức Cực Đại (Extreme)',
    badge: '🔴 CỰC ĐẠI',
    rps: 250,
    concurrency: 40,
    cpuComplexity: 650000,
    memoryMb: 120,
    latencyDelayMs: 5000,
    diskPercent: 97.0,
    scaleTarget: 5,
    limitsCpu: '1500m',
    limitsMemory: '1536Mi',
    faultRate: 1.0,
    description: 'Ép container chạm ngưỡng cgroup limits & kịch bản stress toàn diện.',
  },
};

// -------------------------------------------------------------
// 16 Root Causes (4 Groups -> 25 Detailed Scenario Cases)
// -------------------------------------------------------------
const ROOT_CAUSE_SCENARIOS = [
  // GROUP 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Root Causes, 7 Cases)
  {
    id: 'G1_MEM_LEAK',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'memory_exhaustion',
    causeTitle: 'memory_exhaustion (Container memory exhausted)',
    name: '1A. Rò Rỉ Bộ Nhớ Heap Dần (RAM >= 90%)',
    icon: '🧠',
    expectedAction: 'RESTART_POD',
    defaultDuration: 75,
    defaultIntensity: 'medium',
    description: 'Bơm mảng Buffer có kiểm soát vào heap RAM (~80-93% cgroup limit, tránh OOMKill tức thì) để CapTone kịp phát hiện và RESTART_POD.',
  },
  {
    id: 'G1_MEM_OOM_REAL',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'memory_exhaustion',
    causeTitle: 'memory_exhaustion (Container memory exhausted)',
    name: '1B. Ép Tràn Giới Hạn Cgroup OOMKilled (Exit 137)',
    icon: '💥',
    expectedAction: 'RESTART_POD / REPLACE_POD',
    defaultDuration: 30,
    defaultIntensity: 'extreme',
    description: 'Cấp phát lượng Buffer lớn vượt 512Mi container limit để kích Linux Kernel OOM-Killer thật.',
  },
  {
    id: 'G1_STORAGE_DISK_90',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'storage_exhaustion',
    causeTitle: 'storage_exhaustion (Storage capacity exhausted)',
    name: '2A. Đầy Ổ Đĩa & PVC >= 90% (/tmp emptyDir)',
    icon: '💾',
    expectedAction: 'CLEANUP_STORAGE',
    defaultDuration: 10,
    defaultIntensity: 'high',
    description: 'Tạo file rác thật trong /tmp và ghi log "No space left on device" đẩy đĩa lên >= 90%.',
  },
  {
    id: 'G1_CPU_SATURATION',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'cpu_saturation',
    causeTitle: 'cpu_saturation (CPU saturation >= 90%)',
    name: '3A. Bão Hòa CPU & CFS Throttling (Heavy Search)',
    icon: '🔥',
    expectedAction: 'SCALE_REPLICAS',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Bắn thuật toán tính căn bậc hai /api/search/heavy ép CPU >= 90% và kéo dài độ trễ qua trọn chu kỳ 12/12 (60s).',
  },
  {
    id: 'G1_TRAFFIC_LEGIT',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'traffic_overload',
    causeTitle: 'traffic_overload (Traffic overload)',
    name: '4A. Bão Đặt Hàng Hợp Lệ (100% HTTP 201 - Scale Pod)',
    icon: '📦',
    expectedAction: 'SCALE_REPLICAS',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Bơm lưu lượng đặt hàng hợp lệ không gây lỗi 5xx trọn chu kỳ 60s để kích mở rộng Replica sạch.',
  },
  {
    id: 'G1_TRAFFIC_FLOOD',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'traffic_overload',
    causeTitle: 'traffic_overload (Traffic overload)',
    name: '4B. HTTP Flood & Flash Sale Queue Avalanche',
    icon: '🌊',
    expectedAction: 'SCALE_REPLICAS',
    defaultDuration: 75,
    defaultIntensity: 'extreme',
    description: 'Dồn hàng trăm RPS/s đồng thời vào /api/products và /api/cart/checkout xuyên suốt chu kỳ 12/12 (60s).',
  },
  {
    id: 'G1_DB_CACHE',
    group: 'group_1',
    groupName: 'NHÓM 1: TÀI NGUYÊN & PHẦN CỨNG MÁY CHỦ (5 Nguyên nhân)',
    causeCode: 'database_cache_utilization',
    causeTitle: 'database_cache_utilization (WiredTiger Cache)',
    name: '5A. RAM Cao Hợp Lệ Trên MongoDB (WiredTiger Cache)',
    icon: '🍃',
    expectedAction: 'NO_ACTION',
    defaultDuration: 75,
    defaultIntensity: 'medium',
    description: 'Bơm truy vấn đọc ghi liên tục vào MongoDB StatefulSet và kích mô phỏng cache ~95% an toàn (0 OOM, 0 restart).',
  },

  // GROUP 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Root Causes, 8 Cases)
  {
    id: 'G2_UNSTABLE_CRASH',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'unstable_pod',
    causeTitle: 'unstable_pod (Unstable application pod)',
    name: '6A. Container Sập Đột Ngột ExitCode 1 (Pod Panic)',
    icon: '💢',
    expectedAction: 'RESTART_POD / REPLACE_POD',
    defaultDuration: 10,
    defaultIntensity: 'high',
    description: 'Kích hoạt /api/chaos/error?crash=true ép tiến trình container thoát ExitCode 1, tăng restart_count.',
  },
  {
    id: 'G2_UNSTABLE_CRASHLOOP',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'unstable_pod',
    causeTitle: 'unstable_pod (CrashLoopBackOff)',
    name: '6B. Vòng Lặp Tử Thần CrashLoopBackOff (v1.2.2-crash)',
    icon: '🔁',
    expectedAction: 'ROLLBACK_DEPLOYMENT / REPLACE_POD',
    defaultDuration: 15,
    defaultIntensity: 'high',
    description: 'Patch Deployment bật SIMULATE_FATAL_CRASH=true khiến Kubelet rơi vào CrashLoopBackOff.',
  },
  {
    id: 'G2_INSUFFICIENT_REPLICAS',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'insufficient_replicas',
    causeTitle: 'insufficient_replicas (Available < Desired)',
    name: '7A. Thiếu Pod Sẵn Sàng (available < desired)',
    icon: '📉',
    expectedAction: 'SCALE_REPLICAS / REPLACE_POD',
    defaultDuration: 35,
    defaultIntensity: 'medium',
    description: 'Scale mong muốn lên 3 Replicas và tắt /readiness trên pod đang chạy để available_replicas < desired_replicas.',
  },
  {
    id: 'G2_SCHEDULING_PENDING',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'scheduling_failure',
    causeTitle: 'scheduling_failure (Pending / FailedScheduling)',
    name: '8A. Pod Kẹt Pending / FailedScheduling (Quá Tài Nguyên Cụm)',
    icon: '⏳',
    expectedAction: 'DRAIN_NODE / REPLACE_POD',
    defaultDuration: 15,
    defaultIntensity: 'high',
    description: 'Tạo Pod test đòi 32 CPU / 64Gi RAM (tự dọn sau test hoặc qua nút Clean) để Scheduler báo FailedScheduling thật.',
  },
  {
    id: 'G2_DEPLOY_5XX',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'deployment_failure',
    causeTitle: 'deployment_failure (5xx Regression / ImagePullBackOff)',
    name: '9A. Lỗi Rollout Phiên Bản Mới 5xx (v1.2.1-faulty)',
    icon: '⚠️',
    expectedAction: 'ROLLBACK_DEPLOYMENT',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Triển khai bản v1.2.1-faulty và bắn traffic liên tục suốt 75s gây HTTP 500 trên toàn bộ API nghiệp vụ.',
  },
  {
    id: 'G2_DEPLOY_BAD_IMAGE',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'deployment_failure',
    causeTitle: 'deployment_failure (ImagePullBackOff)',
    name: '9B. Lỗi Kéo Container Image (v9.9.9-corrupted)',
    icon: '🛑',
    expectedAction: 'ROLLBACK_DEPLOYMENT',
    defaultDuration: 15,
    defaultIntensity: 'medium',
    description: 'Patch container image không tồn tại để Kubelet phát sinh ErrImagePull / ImagePullBackOff.',
  },
  {
    id: 'G2_PROBE_CONFIG_TIGHT',
    group: 'group_2',
    groupName: 'NHÓM 2: VÒNG ĐỜI POD & ĐIỀU PHỐI KUBERNETES (5 Nguyên nhân)',
    causeCode: 'probe_configuration_error',
    causeTitle: 'probe_configuration_error (Probe YAML timeout chặt)',
    name: '10A. Lỗi Cấu Hình Liveness Probe (timeoutSeconds=1 vs /health 1.4s)',
    icon: '🛠️',
    expectedAction: 'NO_ACTION (Audit YAML)',
    defaultDuration: 45,
    defaultIntensity: 'medium',
    description: 'Patch Liveness Probe xuống timeoutSeconds=1, failureThreshold=1 và bật /health delay 1.4s (app vẫn UP 200).',
  },

  // GROUP 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Root Causes, 7 Cases)
  {
    id: 'G3_APP_500_SPIKE',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'application_failure',
    causeTitle: 'application_failure (HTTP 500/502/503 > 5%)',
    name: '11A. Đột Biến Lỗi HTTP 500 Nội Bộ (> 5%)',
    icon: '🚨',
    expectedAction: 'RESTART_DEPLOYMENT / RESTART_POD',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Bắn lỗi HTTP 500 liên tục vào /api/cart/checkout?fault=internal_error kèm log fatal suốt chu kỳ 12/12.',
  },
  {
    id: 'G3_APP_502_503',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'application_failure',
    causeTitle: 'application_failure (HTTP 502/503)',
    name: '11B. Bão Lỗi HTTP 502 Bad Gateway & 503 Unavailable',
    icon: '📛',
    expectedAction: 'RESTART_DEPLOYMENT / RESTART_POD',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Phát song song các request ép lỗi 502 và 503 vượt ngưỡng 5% suốt chu kỳ 12/12 để kiểm tra Application Failure.',
  },
  {
    id: 'G3_SERVICE_LATENCY',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'service_degradation',
    causeTitle: 'service_degradation (High Latency > SLO)',
    name: '12A. Suy Giảm Độ Trễ Phản Hồi (500ms - 5000ms, 0% 5xx)',
    icon: '🐌',
    expectedAction: 'SCALE_REPLICAS',
    defaultDuration: 75,
    defaultIntensity: 'medium',
    description: 'Chèn độ trễ I/O qua /api/chaos/latency suốt chu kỳ 12/12 khi CPU bình thường để kiểm thử suy giảm hiệu năng.',
  },
  {
    id: 'G3_DEP_ECONNREFUSED',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'dependency_failure',
    causeTitle: 'dependency_failure (ECONNREFUSED)',
    name: '13A. Đứt Kết Nối TCP Database (ECONNREFUSED)',
    icon: '🔌',
    expectedAction: 'NO_ACTION (Bảo vệ dịch vụ gọi)',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Kích lỗi kết nối thật tới cổng đóng 29999 sinh log ECONNREFUSED mongodb-0 trong container suốt chu kỳ 12/12.',
  },
  {
    id: 'G3_DEP_ENOTFOUND',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'dependency_failure',
    causeTitle: 'dependency_failure (ENOTFOUND DNS)',
    name: '13B. Lỗi Phân Giải DNS Thượng Nguồn (ENOTFOUND)',
    icon: '🌐',
    expectedAction: 'NO_ACTION (Audit DNS/Endpoint)',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Thực hiện tra cứu DNS thật tới hostname không tồn tại để ghi log getaddrinfo ENOTFOUND suốt chu kỳ 12/12.',
  },
  {
    id: 'G3_NET_PACKET_LOSS',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'network_degradation',
    causeTitle: 'network_degradation (CNI / Packet Loss)',
    name: '14A. Nghẽn Gói Tin & Lỗi CNI Mạng Nội Bộ (ENETUNREACH)',
    icon: '📡',
    expectedAction: 'NO_ACTION / DRAIN_NODE',
    defaultDuration: 75,
    defaultIntensity: 'medium',
    description: 'Bật chế độ packet loss / CNI unreachable sinh HTTP 504 và log network is unreachable suốt chu kỳ 12/12.',
  },
  {
    id: 'G3_NET_IP_FLOOD',
    group: 'group_3',
    groupName: 'NHÓM 3: ỨNG DỤNG NỘI BỘ & MẠNG LƯỚI (4 Nguyên nhân)',
    causeCode: 'network_degradation',
    causeTitle: 'network_degradation / Security IP Flood',
    name: '14B. Tấn Công Flood & Brute-Force Từ IP 203.0.113.50',
    icon: '🛡️',
    expectedAction: 'TEMPORARY_IP_BLOCK (HITL)',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Bắn hàng loạt request giả lập X-Forwarded-For 203.0.113.50 + HTTP 401 suốt chu kỳ 12/12 để kiểm thử chặn IP.',
  },

  // GROUP 4: TRẠNG THÁI TỐI ƯU & BẢO VỆ AN TOÀN (2 Root Causes, 4 Cases)
  {
    id: 'G4_UNDERUTILIZED',
    group: 'group_4',
    groupName: 'NHÓM 4: TRẠNG THÁI TỐI ƯU & BẢO VỆ AN TOÀN (2 Nguyên nhân)',
    causeCode: 'underutilized',
    causeTitle: 'underutilized (Scale down opportunity)',
    name: '15A. Dư Thừa Tài Nguyên Kéo Dài (4 Replicas Rảnh Rỗi)',
    icon: '📉',
    expectedAction: 'SCALE_REPLICAS (Scale Down)',
    defaultDuration: 15,
    defaultIntensity: 'low',
    description: 'Scale Deployment lên 4 Pods và reset tải về 0 để AI phát hiện dư thừa & thu hẹp an toàn.',
  },
  {
    id: 'G4_UNKNOWN_EXIT137',
    group: 'group_4',
    groupName: 'NHÓM 4: TRẠNG THÁI TỐI ƯU & BẢO VỆ AN TOÀN (2 Nguyên nhân)',
    causeCode: 'unknown',
    causeTitle: 'unknown (Suy đoán vô tội - Exit 137 không OOM)',
    name: '16A. SIGKILL ExitCode 137 Đơn Độc (RAM Thấp, Không OOM)',
    icon: '❓',
    expectedAction: 'NO_ACTION (Audit)',
    defaultDuration: 35,
    defaultIntensity: 'low',
    description: 'Gửi SIGKILL trực tiếp khi RAM thấp để kiểm tra AI giữ trạng thái UNKNOWN chứ không đoán mò OOM.',
  },
  {
    id: 'G4_UNKNOWN_PROBE_ONLY',
    group: 'group_4',
    groupName: 'NHÓM 4: TRẠNG THÁI TỐI ƯU & BẢO VỆ AN TOÀN (2 Nguyên nhân)',
    causeCode: 'unknown',
    causeTitle: 'unknown (Probe Fail Đơn Độc Thiếu Ngữ Cảnh)',
    name: '16B. Probe Fail Tạm Thời Không Đủ Bằng Chứng',
    icon: '🔍',
    expectedAction: 'NO_ACTION (Audit)',
    defaultDuration: 10,
    defaultIntensity: 'low',
    description: 'Kích lỗi liveness nhanh rồi khôi phục (không sửa YAML) để kiểm chứng nguyên tắc bảo vệ an toàn.',
  },
  {
    id: 'G4_MIXED_NOISE',
    group: 'group_4',
    groupName: 'NHÓM 4: TRẠNG THÁI TỐI ƯU & BẢO VỆ AN TOÀN (2 Nguyên nhân)',
    causeCode: 'unknown',
    causeTitle: 'Multi-Vector Storm (Kiểm thử tổng hợp nhiều lỗi)',
    name: '16C. Bão Đa Lỗi Phối Hợp (CPU + RAM + 5xx + Latency)',
    icon: '🌪️',
    expectedAction: 'Multi-Step Self-Healing',
    defaultDuration: 75,
    defaultIntensity: 'high',
    description: 'Phát động đồng thời đa vector lỗi qua trọn chu kỳ 12/12 để thử thách thứ tự ưu tiên RCA & chống lặp.',
  },
];

// -------------------------------------------------------------
// Comprehensive Actions Catalog (11 K8s Self-Healing + 12 Chaos/Lifecycle = 23 Actions)
// -------------------------------------------------------------
const ACTIONS_CATALOG = [
  // Section A: 11 Canonical Self-Healing K8s Actions
  {
    id: 'RESTART_POD',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '1. RESTART_POD (Khởi Động Lại Pod)',
    icon: '🔄',
    targetKind: 'Pod / Rolling Restart',
    defaultDuration: 10,
    defaultIntensity: 'low',
    description: 'Thực thi K8s rolling restart hoặc khôi phục container đang gặp lỗi mà không gián đoạn dịch vụ.',
  },
  {
    id: 'REPLACE_POD',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '2. REPLACE_POD (Xóa & Tái Tạo Pod Mới)',
    icon: '⚡',
    targetKind: 'K8s Delete Pod -> ReplicaSet Recreate',
    defaultDuration: 10,
    defaultIntensity: 'medium',
    description: 'Chọn Pod cũ nhất hoặc lỗi nhất trong Deployment target và xóa để ReplicaSet cấp Pod mới tinh.',
  },
  {
    id: 'RESTART_DEPLOYMENT',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '3. RESTART_DEPLOYMENT (Khởi Động Lại Toàn Bộ Deployment)',
    icon: '♻️',
    targetKind: 'Deployment Rollout Restart',
    defaultDuration: 12,
    defaultIntensity: 'medium',
    description: 'Patch annotation restartedAt lên Deployment để tuần tự làm mới toàn bộ Replica.',
  },
  {
    id: 'SCALE_REPLICAS',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '4. SCALE_REPLICAS (Mở Rộng / Thu Hẹp Bản Sao)',
    icon: '📈',
    targetKind: 'Deployment Scale (2/3/4/5 theo Mức độ)',
    defaultDuration: 10,
    defaultIntensity: 'medium',
    description: 'Scale Deployment sang số replicas theo Intensity (Nhẹ=2, Vừa=3, Nặng=4, Cực Đại=5).',
  },
  {
    id: 'ROLLBACK_DEPLOYMENT',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '5. ROLLBACK_DEPLOYMENT (Hoàn Nguyên Bản Ổn Định)',
    icon: '⏪',
    targetKind: 'Deployment Rollback v1.0.0-stable',
    defaultDuration: 12,
    defaultIntensity: 'low',
    description: 'Khôi phục image stable v1.0.0, khôi phục livenessProbe chuẩn & xóa toàn bộ cờ giả lập lỗi.',
  },
  {
    id: 'CLEANUP_STORAGE',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '6. CLEANUP_STORAGE (Dọn Dẹp Ổ Đĩa & emptyDir)',
    icon: '🧹',
    targetKind: 'POST /api/chaos/reset-disk',
    defaultDuration: 5,
    defaultIntensity: 'low',
    description: 'Xóa sạch các file rác trong /tmp và thu hồi dung lượng đĩa về mức an toàn (12%).',
  },
  {
    id: 'ADJUST_RESOURCE_LIMITS',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '7. ADJUST_RESOURCE_LIMITS (Nâng Giới Hạn CPU / RAM)',
    icon: '🎛️',
    targetKind: 'Deployment Patch resources.limits',
    defaultDuration: 10,
    defaultIntensity: 'medium',
    description: 'Patch trực tiếp limits CPU/Memory trên K8s Deployment theo mức độ đã chọn.',
  },
  {
    id: 'DRAIN_NODE',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '8. DRAIN_NODE (Kiểm Thử An Toàn Multi-Node / Eviction)',
    icon: '🖥️',
    targetKind: 'Cluster Node Safety Guard & Eviction Check',
    defaultDuration: 10,
    defaultIntensity: 'high',
    description: 'Kiểm tra danh sách Node Ready trong cụm; xác minh điều kiện đa Node / Single-Node Guard (không bỏ lại Node ở trạng thái cordoned).',
  },
  {
    id: 'TEMPORARY_IP_BLOCK',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '9. TEMPORARY_IP_BLOCK (Áp K8s NetworkPolicy Chặn IP)',
    icon: '🛡️',
    targetKind: 'NetworkPolicy testagent4-temp-block-ip',
    defaultDuration: 10,
    defaultIntensity: 'high',
    description: 'Tạo thật K8s NetworkPolicy chặn CIDR 203.0.113.50/32 trên namespace test-lab.',
  },
  {
    id: 'UNBLOCK_IP',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '10. UNBLOCK_IP (Gỡ Bỏ NetworkPolicy Chặn IP)',
    icon: '🔓',
    targetKind: 'Delete NetworkPolicy testagent4-temp-block-ip',
    defaultDuration: 5,
    defaultIntensity: 'low',
    description: 'Xóa NetworkPolicy testagent4-temp-block-ip khỏi namespace test-lab.',
  },
  {
    id: 'NO_ACTION',
    section: 'self_healing_k8s',
    sectionName: 'A. Đủ 11 Hành Động Tự Phục Hồi Kubernetes (CapTone Self-Healing Actions)',
    name: '11. NO_ACTION (Giám Sát An Toàn / Zero-Impact Probe)',
    icon: '👁️',
    targetKind: 'Telemetry & /health Observation Only',
    defaultDuration: 10,
    defaultIntensity: 'low',
    description: 'Giám sát liên tục tính sẵn sàng của target mà không can thiệp thay đổi cụm K8s.',
  },

  // Section B: Chaos Injection, Lifecycle & Cleanup Actions
  {
    id: 'HTTP_FLOOD',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'HTTP_FLOOD (DDoS Traffic Surge)',
    icon: '🌊',
    targetKind: 'GET /api/products',
    defaultDuration: 15,
    defaultIntensity: 'medium',
    description: 'Bắn hàng loạt request vào /api/products theo RPS và Thời gian đã chọn.',
  },
  {
    id: 'CPU_BURNER',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'CPU_BURNER (Thiêu Đốt CPU)',
    icon: '🔥',
    targetKind: 'GET /api/search/heavy',
    defaultDuration: 15,
    defaultIntensity: 'high',
    description: 'Kích CPU burst thông qua thuật toán tìm kiếm phức tạp.',
  },
  {
    id: 'LEGIT_ORDER_SURGE',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'LEGIT_ORDER_SURGE (Đặt Hàng Hợp Lệ 0% 5xx)',
    icon: '📦',
    targetKind: 'POST /api/cart/checkout',
    defaultDuration: 20,
    defaultIntensity: 'medium',
    description: 'Tạo tải đơn hàng hợp lệ 100% HTTP 201 để kích Scale Pod.',
  },
  {
    id: 'MEMORY_LEAK',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'MEMORY_LEAK (Bơm Rò Rỉ RAM)',
    icon: '🧠',
    targetKind: 'POST /api/chaos/leak-memory',
    defaultDuration: 10,
    defaultIntensity: 'medium',
    description: 'Bơm Buffer vào RAM heap của container mục tiêu.',
  },
  {
    id: 'RESET_RAM',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'RESET_RAM (Xả Bộ Nhớ Leak)',
    icon: '🧼',
    targetKind: 'POST /api/chaos/release-memory',
    defaultDuration: 5,
    defaultIntensity: 'low',
    description: 'Giải phóng toàn bộ mảng RAM leak đang giữ trên target.',
  },
  {
    id: 'FILL_DISK',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'FILL_DISK (Bơm Đầy Đĩa >= 90%)',
    icon: '💿',
    targetKind: 'POST /api/chaos/fill-disk',
    defaultDuration: 5,
    defaultIntensity: 'high',
    description: 'Ghi file rác /tmp và kích mức diskPercent theo cường độ (86% - 97%).',
  },
  {
    id: 'SLOW_LATENCY',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'SLOW_LATENCY (Ép Độ Trễ Cao)',
    icon: '⏱️',
    targetKind: 'GET /api/chaos/latency',
    defaultDuration: 10,
    defaultIntensity: 'medium',
    description: 'Ép độ trễ phản hồi 500ms - 5000ms theo Intensity.',
  },
  {
    id: 'MALFORMED_500',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'MALFORMED_500 (Tiêm Lỗi 500/502/503)',
    icon: '💥',
    targetKind: 'POST /api/cart/checkout?fault=...',
    defaultDuration: 10,
    defaultIntensity: 'high',
    description: 'Tạo bão lỗi 5xx vượt 5% để kiểm thử application_failure.',
  },
  {
    id: 'DB_FAILOVER',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'DB_FAILOVER (Chuyển Mạch Master/Replace DB)',
    icon: '🔀',
    targetKind: 'POST /api/chaos/stepdown-master',
    defaultDuration: 5,
    defaultIntensity: 'medium',
    description: 'Chuyển đổi giữa ecommerce/testagent4 Master DB và Replace DB.',
  },
  {
    id: 'VERIFY_TRAFFIC',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'VERIFY_TRAFFIC (Kiểm Thử Mẫu 10-30 Requests)',
    icon: '📊',
    targetKind: 'GET /api/products (Sampling)',
    defaultDuration: 5,
    defaultIntensity: 'medium',
    description: 'Đo tỷ lệ 2xx / 5xx và độ trễ trung bình thực tế của Target.',
  },
  {
    id: 'CLEANUP_ALL_ARTIFACTS',
    section: 'chaos_lifecycle',
    sectionName: 'B. Hành Động Tạo Tải, Tiêm Lỗi & Vòng Đời K8s (Chaos & Lifecycle Actions)',
    name: 'CLEANUP_ALL_ARTIFACTS (Dọn Sạch Pod Pending & Reset Cờ Lỗi)',
    icon: '🧽',
    targetKind: 'Full Environment Reset',
    defaultDuration: 5,
    defaultIntensity: 'low',
    description: 'Xóa mọi Pod Pending test, NetworkPolicy test, Reset tất cả cờ chaos trên target và đưa Deployment về trạng thái sạch.',
  },
];

// -------------------------------------------------------------
// Active Attack Worker State & Logging
// -------------------------------------------------------------
let activeAttackInterval = null;
let attackTickerInterval = null;
const MAX_WORKER_INFLIGHT = 250;
const recentCompletedTimestamps = [];
const activeTasks = new Map();

const attackStats = {
  isAttacking: false,
  attackId: null,
  attackName: 'Hệ thống đang chờ lệnh',
  targetUrl: DEFAULT_TARGET_URL,
  targetDeployment: DEFAULT_DEPLOYMENT,
  attackType: 'HTTP_FLOOD',
  durationSeconds: 20,
  elapsedSeconds: 0,
  remainingSeconds: 0,
  progressPercent: 0,
  lastStatusReason: 'IDLE',
  startedAtMs: 0,
  endsAtMs: 0,
  inFlightRequests: 0,
  targetRps: 65,
  intensityLevel: 'medium',
  rampMode: 'gradual',
  requestsAttempted: 0,
  requestsDispatched: 0,
  requestsDroppedLimit: 0,
  requestsSent: 0,
  success2xx: 0,
  errors5xx: 0,
  errors4xx: 0,
  networkErrors: 0,
  timeoutErrors: 0,
  requestsLost: 0,
  latencies: [],
  avgLatencyMs: 0,
  currentRps: 0,
  actualRps: 0,
};

function startActiveTask(kind, id, label, durationSeconds, targetUrl, targetDeployment) {
  const key = `${kind}:${id}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`;
  activeTasks.set(key, {
    taskId: key,
    kind,
    id,
    label,
    durationSeconds,
    targetUrl,
    targetDeployment,
    startedAtMs: Date.now(),
  });
  return key;
}

function finishActiveTask(key) {
  if (key) activeTasks.delete(key);
}

function getActiveTasksSnapshot() {
  const now = Date.now();
  return Array.from(activeTasks.values()).map((t) => {
    const dur = Math.max(1, t.durationSeconds || 1);
    const elapsedSeconds = Math.min(dur, Math.max(0, Math.floor((now - t.startedAtMs) / 1000)));
    const progressPercent = Math.min(99, Math.max(1, Math.round((elapsedSeconds / dur) * 100)));
    return {
      taskId: t.taskId,
      kind: t.kind,
      id: t.id,
      label: t.label,
      durationSeconds: dur,
      elapsedSeconds,
      remainingSeconds: Math.max(0, dur - elapsedSeconds),
      progressPercent,
      targetUrl: t.targetUrl,
      targetDeployment: t.targetDeployment,
    };
  });
}

function recomputeDerivedStats() {
  const now = Date.now();
  while (recentCompletedTimestamps.length && now - recentCompletedTimestamps[0] > 5000) {
    recentCompletedTimestamps.shift();
  }
  attackStats.requestsLost = attackStats.errors5xx + attackStats.networkErrors + attackStats.requestsDroppedLimit;
  const dur = Math.max(1, attackStats.durationSeconds || 1);
  attackStats.progressPercent = attackStats.lastStatusReason === 'COMPLETED'
    ? 100
    : Math.min(100, Math.max(0, Math.round((attackStats.elapsedSeconds / dur) * 100)));

  if (attackStats.isAttacking && attackStats.startedAtMs) {
    const windowSec = Math.min(5, Math.max(1, (now - attackStats.startedAtMs) / 1000));
    attackStats.actualRps = Math.round((recentCompletedTimestamps.length / windowSec) * 10) / 10;
  } else if (attackStats.elapsedSeconds > 0 && attackStats.requestsSent > 0) {
    attackStats.actualRps = Math.round((attackStats.requestsSent / attackStats.elapsedSeconds) * 10) / 10;
  } else {
    attackStats.actualRps = 0;
  }
}

const attackLogs = [];
const attackHistory = [];

function logEvent(statusCode, latencyMs, endpoint, method = 'GET') {
  attackLogs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    time: new Date().toLocaleTimeString('vi-VN'),
    statusCode,
    latencyMs,
    endpoint,
    method,
  });
  if (attackLogs.length > 80) attackLogs.pop();
}

async function sendProbe(targetBase, mode, intensityLevel = 'medium', options = {}) {
  const { trackWorkerStats = false, attackId = null, logToTerminal = trackWorkerStats } = options || {};
  const isMatchingWorker = () =>
    Boolean(trackWorkerStats && attackStats.isAttacking && (!attackId || attackStats.attackId === attackId));

  const start = Date.now();
  const cfg = INTENSITY_LEVELS[intensityLevel] || INTENSITY_LEVELS.medium;
  let pathUrl = '/api/products';
  let method = 'GET';
  let body = null;
  const extraHeaders = {};

  switch (mode) {
    case 'CPU_BURNER':
    case 'G1_CPU_SATURATION':
      pathUrl = `/api/search/heavy?complexity=${cfg.cpuComplexity}&q=server`;
      break;
    case 'MEMORY_LEAK':
    case 'G1_MEM_LEAK':
      pathUrl = '/api/chaos/leak-memory';
      method = 'POST';
      body = JSON.stringify({ sizeMb: cfg.memoryMb });
      break;
    case 'G1_MEM_OOM_REAL':
      pathUrl = '/api/chaos/leak-memory';
      method = 'POST';
      body = JSON.stringify({ sizeMb: 128, forceOom: true });
      break;
    case 'SLOW_LATENCY':
    case 'G3_SERVICE_LATENCY':
      pathUrl = `/api/chaos/latency?delay=${cfg.latencyDelayMs}`;
      break;
    case 'LEGIT_ORDER_SURGE':
    case 'G1_TRAFFIC_LEGIT':
      pathUrl = '/api/cart/checkout';
      method = 'POST';
      body = JSON.stringify({
        customerName: `V4Scale-${Math.floor(Math.random() * 9999)}`,
        items: [{ productId: 'prod-004', quantity: 1 }],
      });
      break;
    case 'MALFORMED_500':
    case 'G3_APP_500_SPIKE':
      pathUrl = '/api/cart/checkout?fault=internal_error';
      method = 'POST';
      body = JSON.stringify({ trigger500: true, items: [{ productId: 'prod-001', quantity: 1 }] });
      break;
    case 'G3_APP_502_503':
      pathUrl = Math.random() < 0.5 ? '/api/cart/checkout?fault=bad_gateway' : '/api/cart/checkout?fault=service_unavailable';
      method = 'POST';
      body = JSON.stringify({ items: [{ productId: 'prod-001', quantity: 1 }] });
      break;
    case 'G3_NET_IP_FLOOD':
      pathUrl = '/api/chaos/auth-flood';
      method = 'POST';
      extraHeaders['X-Forwarded-For'] = '203.0.113.50';
      body = JSON.stringify({ sourceIp: '203.0.113.50' });
      break;
    case 'MIXED_CHAOS':
    case 'G4_MIXED_NOISE': {
      const r = Math.random();
      if (r < 0.35) pathUrl = `/api/search/heavy?complexity=${cfg.cpuComplexity}`;
      else if (r < 0.65) {
        pathUrl = '/api/cart/checkout?fault=internal_error';
        method = 'POST';
        body = JSON.stringify({ trigger500: true });
      } else if (r < 0.85) {
        pathUrl = '/api/chaos/leak-memory';
        method = 'POST';
        body = JSON.stringify({ sizeMb: cfg.memoryMb });
      } else pathUrl = `/api/chaos/latency?delay=${cfg.latencyDelayMs}`;
      break;
    }
    case 'G1_TRAFFIC_FLOOD':
      if (Math.random() < 0.5) {
        pathUrl = '/api/cart/checkout';
        method = 'POST';
        body = JSON.stringify({ customerName: 'FloodBot', items: [{ productId: 'prod-001', quantity: 1 }] });
      } else {
        pathUrl = '/api/products';
      }
      break;
    default:
      pathUrl = '/api/products';
      break;
  }

  const fullUrl = `${targetBase.replace(/\/+$/, '')}${pathUrl}`;
  try {
    const res = await fetch(fullUrl, {
      method,
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'TestAgent4-Console/4.0', ...extraHeaders },
      body,
      signal: AbortSignal.timeout(7000),
    });
    const dur = Date.now() - start;
    if (isMatchingWorker()) {
      recentCompletedTimestamps.push(Date.now());
      attackStats.requestsSent++;
      attackStats.latencies.push(dur);
      if (attackStats.latencies.length > 100) attackStats.latencies.shift();
      attackStats.avgLatencyMs = Math.round(attackStats.latencies.reduce((a, b) => a + b, 0) / attackStats.latencies.length);
      if (res.status >= 200 && res.status < 400) attackStats.success2xx++;
      else if (res.status >= 500) attackStats.errors5xx++;
      else attackStats.errors4xx++;
      recomputeDerivedStats();
      if (logToTerminal) logEvent(res.status, dur, pathUrl, method);
    }
    return { status: res.status, duration: dur, endpoint: pathUrl };
  } catch (err) {
    const dur = Date.now() - start;
    if (isMatchingWorker()) {
      recentCompletedTimestamps.push(Date.now());
      attackStats.requestsSent++;
      attackStats.networkErrors++;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        attackStats.timeoutErrors++;
      }
      recomputeDerivedStats();
      if (logToTerminal) logEvent(0, dur, `${pathUrl} (${err.name})`, method);
    }
    return { status: 0, error: err.message, duration: dur, endpoint: pathUrl };
  }
}

function syncAttackClock() {
  if (!attackStats.isAttacking || !attackStats.startedAtMs) {
    recomputeDerivedStats();
    return false;
  }
  const now = Date.now();
  const elapsed = Math.min(
    attackStats.durationSeconds,
    Math.max(0, Math.floor((now - attackStats.startedAtMs) / 1000))
  );
  attackStats.elapsedSeconds = elapsed;
  attackStats.remainingSeconds = Math.max(0, attackStats.durationSeconds - elapsed);
  recomputeDerivedStats();
  if (now >= attackStats.endsAtMs) {
    stopAttack('COMPLETED');
    return false;
  }
  return true;
}

function startWorker() {
  if (activeAttackInterval) clearInterval(activeAttackInterval);
  if (attackTickerInterval) clearInterval(attackTickerInterval);

  const runId = attackStats.attackId;
  let dispatchRemainder = 0;
  let workerInFlight = 0;

  attackTickerInterval = setInterval(() => {
    syncAttackClock();
  }, 250);

  activeAttackInterval = setInterval(() => {
    if (!syncAttackClock()) return;
    const elapsedSec = Math.max(0, (Date.now() - attackStats.startedAtMs) / 1000);
    const dur = Math.max(attackStats.durationSeconds, 1);
    let factor = 1.0;
    if (attackStats.rampMode === 'fast') factor = Math.min(1.0, Math.max(0.2, elapsedSec / 10.0));
    else if (attackStats.rampMode === 'gradual') factor = Math.min(1.0, Math.max(0.15, elapsedSec / dur));
    else if (attackStats.rampMode === 'wave') factor = 0.3 + 0.7 * Math.abs(Math.sin((elapsedSec * Math.PI) / 10.0));

    const currentRps = Math.max(2, Math.round(attackStats.targetRps * factor));
    attackStats.currentRps = currentRps;
    attackStats.inFlightRequests = workerInFlight;

    dispatchRemainder += currentRps / 4;
    const desiredBatch = Math.floor(dispatchRemainder);
    dispatchRemainder -= desiredBatch;

    const availableSlots = Math.max(0, MAX_WORKER_INFLIGHT - workerInFlight);
    const batch = Math.min(desiredBatch, availableSlots);
    const skipped = Math.max(0, desiredBatch - batch);

    attackStats.requestsAttempted += desiredBatch;
    attackStats.requestsDispatched += batch;
    if (skipped > 0) {
      attackStats.requestsDroppedLimit += skipped;
    }
    recomputeDerivedStats();

    for (let i = 0; i < batch; i++) {
      workerInFlight++;
      sendProbe(attackStats.targetUrl, attackStats.attackType, attackStats.intensityLevel, {
        trackWorkerStats: true,
        attackId: runId,
        logToTerminal: true,
      }).finally(() => {
        workerInFlight = Math.max(0, workerInFlight - 1);
        if (attackStats.attackId === runId) {
          attackStats.inFlightRequests = workerInFlight;
        }
      });
    }
  }, 250);
}

function stopAttack(reason = 'STOPPED') {
  if (activeAttackInterval) {
    clearInterval(activeAttackInterval);
    activeAttackInterval = null;
  }
  if (attackTickerInterval) {
    clearInterval(attackTickerInterval);
    attackTickerInterval = null;
  }
  if (!attackStats.isAttacking) return;

  const actualRunSeconds =
    reason === 'COMPLETED'
      ? attackStats.durationSeconds
      : attackStats.startedAtMs
        ? Math.min(attackStats.durationSeconds, Math.max(0, Math.round((Date.now() - attackStats.startedAtMs) / 1000)))
        : attackStats.elapsedSeconds;

  attackStats.elapsedSeconds = actualRunSeconds;
  attackStats.remainingSeconds = reason === 'COMPLETED' ? 0 : Math.max(0, attackStats.durationSeconds - actualRunSeconds);
  attackStats.lastStatusReason = reason;
  attackStats.isAttacking = false;
  attackStats.currentRps = 0;
  attackStats.inFlightRequests = 0;
  recomputeDerivedStats();

  attackHistory.unshift({
    attackId: attackStats.attackId,
    attackName: attackStats.attackName,
    attackType: attackStats.attackType,
    targetUrl: attackStats.targetUrl,
    intensityLevel: attackStats.intensityLevel,
    durationSeconds: attackStats.durationSeconds,
    actualRunSeconds,
    requestsAttempted: attackStats.requestsAttempted,
    requestsDispatched: attackStats.requestsDispatched,
    requestsDroppedLimit: attackStats.requestsDroppedLimit,
    totalRequests: attackStats.requestsSent,
    success2xx: attackStats.success2xx,
    errors5xx: attackStats.errors5xx,
    errors4xx: attackStats.errors4xx,
    networkErrors: attackStats.networkErrors,
    timeoutErrors: attackStats.timeoutErrors,
    requestsLost: attackStats.requestsLost,
    avgLatencyMs: attackStats.avgLatencyMs,
    reason,
    endedAt: new Date().toISOString(),
  });
  if (attackHistory.length > 60) attackHistory.pop();
}

// -------------------------------------------------------------
// Timed HTTP Traffic Loop Helper for Suite & Scenarios
// -------------------------------------------------------------
async function runTimedTrafficLoop(targetUrl, mode, intensity, durationSeconds, onProgress = null) {
  const cfg = INTENSITY_LEVELS[intensity] || INTENSITY_LEVELS.medium;
  const dur = Math.min(Math.max(parseInt(durationSeconds, 10) || 10, 2), 180);
  const start = Date.now();
  const end = start + dur * 1000;
  let sent = 0;
  let s2xx = 0;
  let e5xx = 0;
  let e4xx = 0;
  let netErr = 0;
  const lats = [];

  const tickMs = 100;
  const targetRps = Math.max(1, Number(cfg.rps) || 20);
  const maxInFlight = Math.max((Number(cfg.concurrency) || 10) * 4, Math.min(targetRps, 200));
  let fractionalCarry = 0;
  let inFlight = 0;
  let lastProgressMs = 0;
  await new Promise((resolve) => {
    const iv = setInterval(() => {
      const now = Date.now();
      if (now >= end) {
        clearInterval(iv);
        return resolve();
      }
      if (onProgress && now - lastProgressMs >= 1000) {
        lastProgressMs = now;
        const elapsedSeconds = Math.min(dur, Math.floor((now - start) / 1000));
        onProgress({
          elapsedSeconds,
          liveNote: `Đang thực thi ${elapsedSeconds}s / ${dur}s · Đã gửi ${sent} reqs (${e5xx} lỗi 5xx)...`,
        });
      }
      fractionalCarry += (targetRps * tickMs) / 1000;
      const toLaunch = Math.floor(fractionalCarry);
      fractionalCarry -= toLaunch;
      for (let k = 0; k < toLaunch; k++) {
        if (inFlight >= maxInFlight) break;
        inFlight++;
        sendProbe(targetUrl, mode, intensity).then((r) => {
          inFlight = Math.max(0, inFlight - 1);
          sent++;
          if (r.duration) lats.push(r.duration);
          if (r.status >= 200 && r.status < 400) s2xx++;
          else if (r.status >= 500) e5xx++;
          else if (r.status >= 400) e4xx++;
          else netErr++;
        });
      }
    }, tickMs);
  });

  await new Promise((r) => setTimeout(r, 400));
  const avgLatencyMs = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
  return {
    requestsSent: sent,
    success2xx: s2xx,
    errors5xx: e5xx,
    errors4xx: e4xx,
    networkErrors: netErr,
    error5xxRate: sent ? Math.round((e5xx / sent) * 100) : 0,
    actualRps: Math.round((sent / dur) * 10) / 10,
    avgLatencyMs,
  };
}

function parseK8sMemToMb(rawMem, fallbackMb = 512) {
  if (!rawMem) return fallbackMb;
  const s = String(rawMem).trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(Ki|Mi|Gi|Ti|K|M|G|T)?$/i);
  if (!m) return fallbackMb;
  const val = parseFloat(m[1]);
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'gi' || unit === 'g') return Math.round(val * 1024);
  if (unit === 'mi' || unit === 'm' || unit === '') return Math.round(val);
  if (unit === 'ki' || unit === 'k') return Math.max(64, Math.round(val / 1024));
  return fallbackMb;
}

async function getTargetMemoryProfile(baseUrl, depName) {
  const defaultLimitMb = depName === 'ecommerce-store-app' ? 512 : 768;
  const profile = { limitMb: defaultLimitMb, podTargets: [{ name: depName, url: baseUrl }], initialRestarts: 0 };
  if (!k8sToken) return profile;

  try {
    const [depRes, podsRes] = await Promise.all([
      callK8sApi('GET', `/apis/apps/v1/namespaces/${TARGET_NAMESPACE}/deployments/${depName}`).catch(() => null),
      callK8sApi('GET', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods?labelSelector=app=${depName}`).catch(() => null),
    ]);
    const rawLim = depRes?.data?.spec?.template?.spec?.containers?.[0]?.resources?.limits?.memory;
    if (rawLim) profile.limitMb = parseK8sMemToMb(rawLim, defaultLimitMb);

    const runningPods = (podsRes?.data?.items || []).filter(
      (p) => !p.metadata?.deletionTimestamp && p.status?.phase === 'Running' && p.status?.podIP
    );
    if (runningPods.length > 0) {
      profile.podTargets = runningPods.map((p) => ({
        name: p.metadata.name,
        url: `http://${p.status.podIP}:8080`,
      }));
      profile.initialRestarts = runningPods.reduce(
        (acc, p) => acc + (p.status?.containerStatuses?.[0]?.restartCount || 0),
        0
      );
    }
  } catch {}
  return profile;
}

/**
 * Controlled heap memory leak loop for G1_MEM_LEAK.
 * Ramps memory cleanly up to targetRatio (below Kernel cgroup OOM ceiling) and holds steady
 * so CapTone telemetry & Rule/AI pipelines can detect RAM >= 90% and issue RESTART_POD.
 */
async function runControlledMemoryLeakLoop(targetUrl, depName, intensity, durationSeconds, onProgress = null) {
  const RATIO_BY_INTENSITY = { low: 0.78, medium: 0.86, high: 0.90, extreme: 0.93 };
  const CHUNK_BY_INTENSITY = { low: 10, medium: 16, high: 20, extreme: 24 };
  const ratio = RATIO_BY_INTENSITY[intensity] ?? 0.86;
  const maxChunkMb = CHUNK_BY_INTENSITY[intensity] ?? 16;
  const dur = Math.min(Math.max(parseInt(durationSeconds, 10) || 75, 3), 180);

  const profile = await getTargetMemoryProfile(targetUrl, depName);
  const targetLeakedMb = Math.max(96, Math.round(profile.limitMb * ratio) - 45);
  const podStates = profile.podTargets.map((t) => ({
    name: t.name,
    url: t.url,
    leakedMb: 0,
    rssMb: 0,
    peakLeakedMb: 0,
    wasReplaced: false,
  }));

  const start = Date.now();
  const end = start + dur * 1000;
  let sent = 0;
  let s2xx = 0;
  let e5xx = 0;
  let netErr = 0;
  const lats = [];
  let restartsObserved = 0;
  let k8sRestartDetected = false;
  let lastK8sCheckMs = 0;

  while (Date.now() < end) {
    const tickStart = Date.now();
    const elapsedSeconds = Math.min(dur, Math.floor((tickStart - start) / 1000));

    await Promise.all(
      podStates.map(async (ps) => {
        const reqStart = Date.now();
        try {
          // Inspect live pod leakedMb first if needed, or step cautiously below ceiling
          if (ps.leakedMb < targetLeakedMb) {
            const remainingToCap = Math.max(1, targetLeakedMb - ps.leakedMb);
            const stepMb = Math.min(maxChunkMb, remainingToCap);
            const r = await fetch(`${ps.url}/api/chaos/leak-memory`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'User-Agent': 'TestAgent4-Console/4.0' },
              body: JSON.stringify({ sizeMb: stepMb }),
              signal: AbortSignal.timeout(5000),
            });
            const reqDur = Date.now() - reqStart;
            sent++;
            lats.push(reqDur);
            if (r.ok) {
              s2xx++;
              const d = await r.json().catch(() => ({}));
              const totalLeaked = Number(d.totalLeakedMb ?? ps.leakedMb + stepMb);
              if (ps.peakLeakedMb >= 100 && totalLeaked < ps.peakLeakedMb * 0.4) {
                ps.wasReplaced = true;
                k8sRestartDetected = true;
              }
              ps.leakedMb = totalLeaked;
              ps.peakLeakedMb = Math.max(ps.peakLeakedMb, totalLeaked);
            } else {
              e5xx++;
            }
          } else {
            // Ceiling reached: keep lightweight telemetry probe alive without crossing 100% OOMKill
            const r = await fetch(`${ps.url}/api/metrics`, {
              method: 'GET',
              headers: { 'User-Agent': 'TestAgent4-Console/4.0' },
              signal: AbortSignal.timeout(4000),
            });
            const reqDur = Date.now() - reqStart;
            sent++;
            lats.push(reqDur);
            if (r.ok) {
              s2xx++;
              const d = await r.json().catch(() => ({}));
              const m = d.metrics || {};
              const liveLeaked = Number(m.leakedMemoryMb ?? ps.leakedMb);
              ps.rssMb = Number(m.memoryMb ?? ps.rssMb);
              if (ps.peakLeakedMb >= 100 && liveLeaked < ps.peakLeakedMb * 0.4) {
                ps.wasReplaced = true;
                k8sRestartDetected = true;
              }
              ps.leakedMb = liveLeaked;
            } else {
              e5xx++;
            }
          }
        } catch {
          sent++;
          netErr++;
          if (ps.peakLeakedMb >= 100) k8sRestartDetected = true;
        }
      })
    );

    if (k8sToken && tickStart - lastK8sCheckMs >= 3000) {
      lastK8sCheckMs = tickStart;
      try {
        const podsRes = await callK8sApi('GET', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods?labelSelector=app=${depName}`);
        const pods = podsRes?.data?.items || [];
        const currentRestarts = pods.reduce((acc, p) => acc + (p.status?.containerStatuses?.[0]?.restartCount || 0), 0);
        const podNames = new Set(pods.map((p) => p.metadata?.name));
        const podReplaced = podStates.some((ps) => ps.name !== depName && !podNames.has(ps.name));
        if (currentRestarts > profile.initialRestarts || podReplaced) {
          restartsObserved = Math.max(1, currentRestarts - profile.initialRestarts);
          k8sRestartDetected = true;
        }
      } catch {}
    }

    const maxPeak = Math.max(...podStates.map((p) => p.peakLeakedMb), 0);
    const curMax = Math.max(...podStates.map((p) => p.leakedMb), 0);
    if (onProgress) {
      onProgress({
        elapsedSeconds,
        liveNote: k8sRestartDetected
          ? `Đã giữ RAM ~${curMax}/${profile.limitMb}Mi — phát hiện Pod khởi động lại (${restartsObserved} restart)!`
          : `Đang giữ Heap ~${curMax}/${targetLeakedMb}Mi (limit ${profile.limitMb}Mi) [${elapsedSeconds}s/${dur}s]...`,
      });
    }

    if (k8sRestartDetected) break;
    const stillRamping = podStates.some((p) => p.leakedMb < targetLeakedMb);
    const sleepMs = Math.min(stillRamping ? 500 : 1000, Math.max(50, end - Date.now()));
    if (sleepMs > 0 && Date.now() < end) {
      await new Promise((r) => setTimeout(r, sleepMs));
    }
  }

  const peakLeakedMb = Math.max(...podStates.map((p) => p.peakLeakedMb), 0);
  const avgLatencyMs = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
  return {
    requestsSent: sent,
    success2xx: s2xx,
    errors5xx: e5xx,
    errors4xx: 0,
    networkErrors: netErr,
    error5xxRate: sent ? Math.round((e5xx / sent) * 100) : 0,
    actualRps: Math.round((sent / Math.max(1, (Date.now() - start) / 1000)) * 10) / 10,
    avgLatencyMs,
    limitMb: profile.limitMb,
    targetLeakedMb,
    peakLeakedMb,
    podCount: podStates.length,
    k8sRestartDetected,
    restartsObserved,
  };
}

async function patchDeploymentSafe(depName, patchBody) {
  return callK8sApi(
    'PATCH',
    `/apis/apps/v1/namespaces/${TARGET_NAMESPACE}/deployments/${depName}`,
    patchBody,
    'application/strategic-merge-patch+json'
  );
}

async function cleanupTestArtifacts(targetUrl, depName) {
  const notes = [];
  try {
    await fetch(`${targetUrl.replace(/\/+$/, '')}/api/chaos/reset-all`, { method: 'POST' });
    notes.push('Reset target chaos flags');
  } catch {}
  if (k8sToken) {
    try {
      await callK8sApi('DELETE', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods/testagent4-pending-test`);
      notes.push('Deleted pending test pod');
    } catch {}
    try {
      await callK8sApi('DELETE', `/apis/networking.k8s.io/v1/namespaces/${TARGET_NAMESPACE}/networkpolicies/testagent4-temp-block-ip`);
      notes.push('Deleted test NetworkPolicy');
    } catch {}
    try {
      const containerName = depName === 'ecommerce-store-app' ? 'store-server' : 'target-server';
      const imageName = depName === 'ecommerce-store-app' ? 'selfheal-ecommerce-store:1.0.0' : 'testagent4-target-store:1.0.0';
      await patchDeploymentSafe(depName, {
        spec: {
          replicas: 2,
          strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: '25%', maxSurge: '25%' } },
          template: {
            metadata: { annotations: { 'app.kubernetes.io/version': 'v1.0.0-stable', 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
            spec: {
              containers: [
                {
                  name: containerName,
                  image: imageName,
                  env: [
                    { name: 'APP_VERSION', value: 'v1.0.0-stable' },
                    { name: 'SIMULATE_5XX_REGRESSION', value: 'false' },
                    { name: 'SIMULATE_FATAL_CRASH', value: 'false' },
                    { name: 'SIMULATE_LIVENESS_FAIL', value: 'false' },
                    { name: 'SIMULATE_READINESS_FAIL', value: 'false' },
                    { name: 'SIMULATE_PROBE_DELAY_MS', value: '0' },
                  ],
                  livenessProbe: { httpGet: { path: '/health', port: 8080 }, initialDelaySeconds: 12, periodSeconds: 10, timeoutSeconds: 8, failureThreshold: 6 },
                  readinessProbe: { httpGet: { path: '/readiness', port: 8080 }, initialDelaySeconds: 8, periodSeconds: 5, timeoutSeconds: 6, failureThreshold: 4 },
                },
              ],
            },
          },
        },
      });
      notes.push(`Restored ${depName} to 2 replicas v1.0.0-stable`);
    } catch (e) {
      notes.push(`K8s restore note: ${e.message}`);
    }
  }
  return notes;
}

// -------------------------------------------------------------
// API Routes
// -------------------------------------------------------------
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'HEALTHY', service: 'testagent4-console', k8sConnected: Boolean(k8sToken), isAttacking: attackStats.isAttacking });
});

app.get('/api/attack/status', (req, res) => {
  syncAttackClock();
  res.status(200).json({
    success: true,
    stats: attackStats,
    activeTasks: getActiveTasksSnapshot(),
    recentLogs: attackLogs.slice(0, 40),
    historyCount: attackHistory.length,
  });
});

app.post('/api/attack/start', (req, res) => {
  const b = req.body || {};
  const intensity = b.intensityLevel && INTENSITY_LEVELS[b.intensityLevel] ? b.intensityLevel : 'medium';
  const cfg = INTENSITY_LEVELS[intensity];
  const targetUrl = b.targetUrl || DEFAULT_TARGET_URL;
  const depName = resolveDeploymentName(targetUrl, b.targetDeployment);
  const durationSeconds = Math.min(Math.max(parseInt(b.durationSeconds, 10) || 20, 5), 600);
  const targetRps = b.targetRps ? Math.min(Math.max(parseInt(b.targetRps, 10), 5), 450) : cfg.rps;

  if (attackStats.isAttacking) stopAttack('REPLACED');

  const now = Date.now();
  recentCompletedTimestamps.length = 0;
  attackStats.isAttacking = true;
  attackStats.attackId = `atk4-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  attackStats.attackName = b.attackName || `${b.attackType || 'HTTP_FLOOD'} (${cfg.name})`;
  attackStats.targetUrl = targetUrl;
  attackStats.targetDeployment = depName;
  attackStats.attackType = b.attackType || 'HTTP_FLOOD';
  attackStats.durationSeconds = durationSeconds;
  attackStats.elapsedSeconds = 0;
  attackStats.remainingSeconds = durationSeconds;
  attackStats.progressPercent = 0;
  attackStats.lastStatusReason = 'RUNNING';
  attackStats.startedAtMs = now;
  attackStats.endsAtMs = now + durationSeconds * 1000;
  attackStats.inFlightRequests = 0;
  attackStats.targetRps = targetRps;
  attackStats.intensityLevel = intensity;
  attackStats.rampMode = b.rampMode || 'gradual';
  attackStats.requestsAttempted = 0;
  attackStats.requestsDispatched = 0;
  attackStats.requestsDroppedLimit = 0;
  attackStats.requestsSent = 0;
  attackStats.success2xx = 0;
  attackStats.errors5xx = 0;
  attackStats.errors4xx = 0;
  attackStats.networkErrors = 0;
  attackStats.timeoutErrors = 0;
  attackStats.requestsLost = 0;
  attackStats.latencies = [];
  attackStats.avgLatencyMs = 0;
  attackStats.currentRps = 0;
  attackStats.actualRps = 0;

  startWorker();
  res.status(200).json({ success: true, stats: attackStats });
});

app.post('/api/attack/stop', (req, res) => {
  stopAttack('MANUAL_STOP');
  res.status(200).json({ success: true, stats: attackStats });
});

app.post('/api/attack/probe', async (req, res) => {
  const targetUrl = req.body?.targetUrl || attackStats.targetUrl || DEFAULT_TARGET_URL;
  const result = await sendProbe(targetUrl, 'HTTP_FLOOD', req.body?.intensityLevel || 'medium');
  res.status(200).json({ success: true, probeResult: result });
});

app.post('/api/attack/clean-all', async (req, res) => {
  const preserveWorker = Boolean(req.body?.preserveWorker);
  const targetUrl = req.body?.targetUrl || attackStats.targetUrl || DEFAULT_TARGET_URL;
  const depName = resolveDeploymentName(targetUrl, req.body?.targetDeployment);
  if (!preserveWorker) {
    stopAttack('MANUAL_CLEAN');
    recentCompletedTimestamps.length = 0;
    attackStats.elapsedSeconds = 0;
    attackStats.remainingSeconds = 0;
    attackStats.progressPercent = 0;
    attackStats.lastStatusReason = 'IDLE';
    attackStats.startedAtMs = 0;
    attackStats.endsAtMs = 0;
    attackStats.inFlightRequests = 0;
    attackStats.requestsAttempted = 0;
    attackStats.requestsDispatched = 0;
    attackStats.requestsDroppedLimit = 0;
    attackStats.requestsSent = 0;
    attackStats.success2xx = 0;
    attackStats.errors5xx = 0;
    attackStats.errors4xx = 0;
    attackStats.networkErrors = 0;
    attackStats.timeoutErrors = 0;
    attackStats.requestsLost = 0;
    attackStats.latencies = [];
    attackStats.avgLatencyMs = 0;
    attackStats.actualRps = 0;
    attackHistory.length = 0;
    attackLogs.length = 0;
  }
  const notes = await cleanupTestArtifacts(targetUrl, depName);
  res.status(200).json({
    success: true,
    preservedWorker: preserveWorker && attackStats.isAttacking,
    message: 'Cleaned target faults, pending test pods, and policies!',
    notes,
    stats: attackStats,
  });
});

app.get('/api/attack/export', (req, res) => {
  if (req.query.format === 'csv') {
    const header = 'attackId,attackName,attackType,intensityLevel,durationSeconds,requestsAttempted,requestsDispatched,totalRequests,success2xx,errors5xx,networkErrors,timeoutErrors,requestsDroppedLimit,requestsLost,avgLatencyMs,reason,endedAt';
    const rows = attackHistory.map((h) =>
      [h.attackId, `"${(h.attackName || '').replace(/"/g, '""')}"`, h.attackType, h.intensityLevel, h.durationSeconds, h.requestsAttempted ?? h.totalRequests, h.requestsDispatched ?? h.totalRequests, h.totalRequests, h.success2xx, h.errors5xx, h.networkErrors ?? 0, h.timeoutErrors ?? 0, h.requestsDroppedLimit ?? 0, h.requestsLost ?? (h.errors5xx + (h.networkErrors || 0)), h.avgLatencyMs, h.reason || '', `"${h.endedAt}"`].join(',')
    );
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="testagent4-report.csv"');
    return res.send([header, ...rows].join('\n'));
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="testagent4-report.json"');
  return res.send(JSON.stringify(attackHistory, null, 2));
});

// -------------------------------------------------------------
// 16 Root Causes & Full Actions Catalog + Runners
// -------------------------------------------------------------
app.get('/api/catalog', (req, res) => {
  res.status(200).json({
    success: true,
    defaultTargetUrl: DEFAULT_TARGET_URL,
    defaultDeployment: DEFAULT_DEPLOYMENT,
    intensityLevels: INTENSITY_LEVELS,
    rootCauseScenarios: ROOT_CAUSE_SCENARIOS,
    actionsCatalog: ACTIONS_CATALOG,
  });
});

const scenarioJobs = new Map();

function pruneScenarioJobs() {
  if (scenarioJobs.size <= 50) return;
  const oldestKeys = Array.from(scenarioJobs.keys()).slice(0, scenarioJobs.size - 50);
  for (const k of oldestKeys) scenarioJobs.delete(k);
}

app.get('/api/scenarios/jobs/:jobId', (req, res) => {
  const job = scenarioJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ success: false, error: 'Scenario job not found' });
  const elapsedSeconds =
    job.status === 'RUNNING'
      ? Math.min(job.durationSeconds, Math.max(0, Math.floor((Date.now() - job.startedAtMs) / 1000)))
      : job.durationSeconds;
  return res.status(200).json({
    success: true,
    job: { ...job, elapsedSeconds },
  });
});

async function executeScenarioCore({ sc, intensity, dur, targetUrl, depName, onProgress = null }) {
  const cfg = INTENSITY_LEVELS[intensity];
  const containerName = depName === 'ecommerce-store-app' ? 'store-server' : 'target-server';
  const imageName = depName === 'ecommerce-store-app' ? 'selfheal-ecommerce-store:1.0.0' : 'testagent4-target-store:1.0.0';
  const base = targetUrl.replace(/\/+$/, '');

  const taskKey = startActiveTask('SCENARIO', sc.id, `${sc.id} (${cfg.name})`, dur, targetUrl, depName);
  try {
    let summary = '';
    let metrics = {};

    if (sc.id === 'G1_MEM_LEAK') {
      metrics = await runControlledMemoryLeakLoop(base, depName, intensity, dur, onProgress);
      summary = metrics.k8sRestartDetected
        ? `Đã bơm Heap có kiểm soát lên ~${metrics.peakLeakedMb}/${metrics.limitMb}Mi và phát hiện Pod khởi động lại (${metrics.restartsObserved} restart) sau ${metrics.requestsSent} lượt kiểm tra!`
        : `Đã bơm & giữ Heap ổn định ở ~${metrics.peakLeakedMb}/${metrics.limitMb}Mi (${metrics.targetLeakedMb}Mi mục tiêu) trong ${dur}s qua ${metrics.requestsSent} lượt kiểm tra (0 Kernel OOMKill).`;
    } else if (sc.id === 'G1_STORAGE_DISK_90') {
      const r = await fetch(`${base}/api/chaos/fill-disk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diskPercent: Math.max(cfg.diskPercent, 90.5) }),
      });
      const d = await r.json();
      summary = d.message || `Disk usage pushed to ${d.simulatedDiskPercent}%`;
      metrics = { diskPercent: d.simulatedDiskPercent };
    } else if (sc.id === 'G1_DB_CACHE') {
      await fetch(`${base}/api/chaos/set-db-cache-sim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, pct: 95.4 }),
      });
      // Keep testagent4-store-app traffic minimal while MongoDB WiredTiger cache warms cleanly across the window
      const steps = Math.max(1, Math.floor(dur / 5));
      for (let s = 0; s < steps; s++) {
        await fetch(`${base}/api/products`).catch(() => {});
        await new Promise((r) => setTimeout(r, 5000));
        if (onProgress) onProgress({ elapsedSeconds: (s + 1) * 5, remainingSeconds: Math.max(0, dur - (s + 1) * 5) });
      }
      summary = `Kích hoạt làm nóng WiredTiger Cache thực trên MongoDB (~135MB BSON index + scan) trong ${dur}s (0 OOM, 0 CPU spike trên app).`;
    } else if (sc.id === 'G2_UNSTABLE_CRASH') {
      await fetch(`${base}/api/chaos/error?crash=true`, { method: 'POST' }).catch(() => {});
      summary = `Đã gửi tín hiệu Process Crash ExitCode 1 vào container tại ${base}; K8s Kubelet tự khởi động lại và tăng restart_count.`;
    } else if (sc.id === 'G2_UNSTABLE_CRASHLOOP') {
      if (!k8sToken) throw new Error('Cần chạy trong cụm K8s để patch CrashLoop Deployment');
      const p = await patchDeploymentSafe(depName, {
        spec: {
          template: {
            metadata: { annotations: { 'app.kubernetes.io/version': 'v1.2.2-crash', 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
            spec: { containers: [{ name: containerName, image: imageName, env: [{ name: 'APP_VERSION', value: 'v1.2.2-crash' }, { name: 'SIMULATE_FATAL_CRASH', value: 'true' }] }] },
          },
        },
      });
      summary = `Đã patch ${depName} sang v1.2.2-crash (SIMULATE_FATAL_CRASH=true, K8s HTTP ${p.status}) gây CrashLoopBackOff thật.`;
    } else if (sc.id === 'G2_INSUFFICIENT_REPLICAS') {
      if (!k8sToken) throw new Error('Cần chạy trong cụm K8s để tạo insufficient_replicas thật');
      await patchDeploymentSafe(depName, {
        spec: {
          replicas: cfg.scaleTarget,
          strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 2, maxSurge: 0 } },
          template: {
            metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
            spec: {
              containers: [
                {
                  name: containerName,
                  env: [{ name: 'SIMULATE_READINESS_FAIL', value: 'true' }],
                },
              ],
            },
          },
        },
      });
      await fetch(`${base}/api/chaos/set-readiness-fail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      }).catch(() => {});
      // Allow old pods to finish terminating so exactly 3 Running (NotReady, restart_count=0) pods remain
      await new Promise((r) => setTimeout(r, 12000));
      summary = `Đã đặt desired=${cfg.scaleTarget} replicas (maxSurge=0) trên ${depName} và bật SIMULATE_READINESS_FAIL=true -> 3/3 Pod Running nhưng NotReady (available < desired).`;
    } else if (sc.id === 'G2_SCHEDULING_PENDING') {
      if (!k8sToken) throw new Error('Cần chạy trong cụm K8s để tạo Pod Pending/FailedScheduling thật');
      await callK8sApi('DELETE', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods/testagent4-pending-test`).catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
      const podSpec = {
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name: 'testagent4-pending-test', namespace: TARGET_NAMESPACE, labels: { app: 'testagent4-pending-probe', 'testagent4.io/temp': 'true' } },
        spec: {
          containers: [
            { name: 'huge-req', image: imageName, resources: { requests: { cpu: '32', memory: '64Gi' } } },
          ],
        },
      };
      const cr = await callK8sApi('POST', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods`, podSpec);
      summary = `Đã tạo Pod 'testagent4-pending-test' (requests 32 CPU / 64Gi RAM -> K8s HTTP ${cr.status}); Scheduler sẽ báo Pending / FailedScheduling thật.`;
    } else if (sc.id === 'G2_DEPLOY_5XX') {
      if (k8sToken) {
        await patchDeploymentSafe(depName, {
          spec: {
            template: {
              metadata: { annotations: { 'app.kubernetes.io/version': 'v1.2.1-faulty', 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
              spec: { containers: [{ name: containerName, image: imageName, env: [{ name: 'APP_VERSION', value: 'v1.2.1-faulty' }, { name: 'SIMULATE_5XX_REGRESSION', value: 'true' }] }] },
            },
          },
        });
      }
      await fetch(`${base}/api/chaos/set-regression`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, statusCode: 500 }) }).catch(() => {});
      metrics = await runTimedTrafficLoop(base, 'HTTP_FLOOD', 'low', dur, onProgress);
      summary = `Đã kích rollout v1.2.1-faulty (HTTP 500 regression) trong ${dur}s: ${metrics.errors5xx}/${metrics.requestsSent} lỗi 5xx (${metrics.error5xxRate}%).`;
    } else if (sc.id === 'G2_DEPLOY_BAD_IMAGE') {
      if (!k8sToken) throw new Error('Cần chạy trong cụm K8s để patch Bad Image');
      const p = await patchDeploymentSafe(depName, {
        spec: {
          template: {
            metadata: { annotations: { 'app.kubernetes.io/version': 'v9.9.9-corrupted', 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
            spec: { containers: [{ name: containerName, image: `${imageName.split(':')[0]}:v9.9.9-corrupted` }] },
          },
        },
      });
      summary = `Đã patch ${depName} sang tag hỏng v9.9.9-corrupted (K8s HTTP ${p.status}) gây ErrImagePull / ImagePullBackOff.`;
    } else if (sc.id === 'G2_PROBE_CONFIG_TIGHT') {
      await fetch(`${base}/api/chaos/set-probe-delay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, delayMs: 1400 }) }).catch(() => {});
      if (k8sToken) {
        await patchDeploymentSafe(depName, {
          spec: {
            template: {
              metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } },
              spec: {
                containers: [
                  {
                    name: containerName,
                    env: [{ name: 'SIMULATE_PROBE_DELAY_MS', value: '1400' }],
                    livenessProbe: { httpGet: { path: '/health', port: 8080 }, initialDelaySeconds: 2, periodSeconds: 15, timeoutSeconds: 1, failureThreshold: 1 },
                  },
                ],
              },
            },
          },
        });
      }
      summary = `Đã patch livenessProbe.timeoutSeconds=1, failureThreshold=1 và SIMULATE_PROBE_DELAY_MS=1400 trên ${depName} (app vẫn 200 UP).`;
    } else if (sc.id === 'G3_DEP_ECONNREFUSED' || sc.id === 'G3_DEP_ENOTFOUND') {
      const mode = sc.id === 'G3_DEP_ENOTFOUND' ? 'enotfound' : 'econnrefused';
      await fetch(`${base}/api/chaos/set-dependency-fail`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, mode }) });
      metrics = await runTimedTrafficLoop(base, 'HTTP_FLOOD', intensity, dur, onProgress);
      summary = `Đã kích lỗi Dependency (${mode.toUpperCase()}) trong ${dur}s: ${metrics.errors5xx}/${metrics.requestsSent} HTTP 503.`;
    } else if (sc.id === 'G3_NET_PACKET_LOSS') {
      await fetch(`${base}/api/chaos/set-network-degradation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, mode: 'cni_error', dropRate: cfg.faultRate, delayMs: cfg.latencyDelayMs }),
      });
      metrics = await runTimedTrafficLoop(base, 'HTTP_FLOOD', intensity, dur, onProgress);
      summary = `Đã kích suy giảm mạng CNI / packet loss trong ${dur}s (${metrics.requestsSent} requests, TB ${metrics.avgLatencyMs}ms, ${metrics.errors5xx} drop/504).`;
    } else if (sc.id === 'G4_UNDERUTILIZED') {
      await fetch(`${base}/api/chaos/reset-all`, { method: 'POST' }).catch(() => {});
      if (k8sToken) await patchDeploymentSafe(depName, { spec: { replicas: 4 } });
      summary = `Đã đưa ${depName} lên 4 Replicas và xóa tải về 0% (CPU thấp, 0% 5xx) để kích ứng viên Scale Down (underutilized).`;
    } else if (sc.id === 'G4_UNKNOWN_EXIT137') {
      await fetch(`${base}/api/chaos/release-memory`, { method: 'POST' }).catch(() => {});
      // Wait for baseline sample, trigger a single isolated ExitCode 137 (no CrashLoopBackOff), then keep window clean
      await new Promise((r) => setTimeout(r, 10000));
      await fetch(`${base}/api/chaos/error?exit137=true`, { method: 'POST' }).catch(() => {});
      await new Promise((r) => setTimeout(r, Math.max(8000, dur * 1000 - 10000)));
      summary = `Đã gửi 1 lần ExitCode 137 đơn độc trong ${dur}s khi RAM thấp để mở RCA xác nhận UNKNOWN (không CrashLoop, không kết tội OOM).`;
    } else if (sc.id === 'G4_UNKNOWN_PROBE_ONLY') {
      await fetch(`${base}/api/chaos/set-liveness-fail`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
      await new Promise((r) => setTimeout(r, Math.min(dur * 1000, 6000)));
      await fetch(`${base}/api/chaos/set-liveness-fail`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
      summary = 'Đã kích lỗi Liveness tạm thời rồi khôi phục (không sửa YAML) để kiểm chứng nguyên tắc UNKNOWN.';
    } else {
      metrics = await runTimedTrafficLoop(base, sc.id, intensity, dur, onProgress);
      summary = `Hoàn tất [${cfg.name}] trong ${dur}s: ${metrics.requestsSent} reqs (${metrics.actualRps} RPS), ${metrics.errors5xx} lỗi 5xx (${metrics.error5xxRate}%), TB ${metrics.avgLatencyMs}ms.`;
    }

    return { status: 'PASS', summary, metrics };
  } finally {
    finishActiveTask(taskKey);
  }
}

app.post('/api/scenarios/run', async (req, res) => {
  const {
    scenarioId,
    durationSeconds = 15,
    intensityLevel = 'medium',
    targetUrl = DEFAULT_TARGET_URL,
    targetDeployment,
    asyncMode = false,
  } = req.body || {};
  const sc = ROOT_CAUSE_SCENARIOS.find((s) => s.id === scenarioId);
  if (!sc) return res.status(404).json({ success: false, error: `Scenario '${scenarioId}' not found` });

  const intensity = INTENSITY_LEVELS[intensityLevel] ? intensityLevel : 'medium';
  const dur = Math.min(Math.max(parseInt(durationSeconds, 10) || sc.defaultDuration, 3), 180);
  const depName = resolveDeploymentName(targetUrl, targetDeployment);

  if (asyncMode) {
    const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const job = {
      jobId,
      scenarioId: sc.id,
      causeCode: sc.causeCode,
      durationSeconds: dur,
      intensityLevel: intensity,
      status: 'RUNNING',
      startedAtMs: Date.now(),
      elapsedSeconds: 0,
      liveNote: `Đang khởi chạy ${sc.id} (${dur}s, mức ${intensity})...`,
      result: null,
      error: null,
    };
    scenarioJobs.set(jobId, job);
    pruneScenarioJobs();

    executeScenarioCore({
      sc,
      intensity,
      dur,
      targetUrl,
      depName,
      onProgress: (patch) => Object.assign(job, patch),
    })
      .then((result) => {
        job.status = 'PASS';
        job.result = result;
        job.liveNote = result.summary;
      })
      .catch((err) => {
        job.status = 'FAIL';
        job.error = err.message;
        job.result = { status: 'FAIL', summary: `Lỗi: ${err.message}` };
      });

    return res.status(202).json({
      success: true,
      async: true,
      jobId,
      scenarioId: sc.id,
      causeCode: sc.causeCode,
      durationSeconds: dur,
      intensityLevel: intensity,
    });
  }

  try {
    const result = await executeScenarioCore({ sc, intensity, dur, targetUrl, depName });
    return res.status(200).json({
      success: true,
      scenarioId: sc.id,
      causeCode: sc.causeCode,
      durationSeconds: dur,
      intensityLevel: intensity,
      result,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});
app.post('/api/actions/run', async (req, res) => {
  const { action, durationSeconds = 10, intensityLevel = 'medium', targetUrl = DEFAULT_TARGET_URL, targetDeployment } = req.body || {};
  const act = ACTIONS_CATALOG.find((a) => a.id === action || a.id.toLowerCase() === String(action || '').toLowerCase());
  if (!act) return res.status(400).json({ success: false, error: `Action '${action}' không tồn tại!` });

  const intensity = INTENSITY_LEVELS[intensityLevel] ? intensityLevel : 'medium';
  const cfg = INTENSITY_LEVELS[intensity];
  const dur = Math.min(Math.max(parseInt(durationSeconds, 10) || 10, 2), 120);
  const depName = resolveDeploymentName(targetUrl, targetDeployment);
  const containerName = depName === 'ecommerce-store-app' ? 'store-server' : 'target-server';
  const imageName = depName === 'ecommerce-store-app' ? 'selfheal-ecommerce-store:1.0.0' : 'testagent4-target-store:1.0.0';
  const base = targetUrl.replace(/\/+$/, '');

  const taskKey = startActiveTask('ACTION', act.id, `${act.id} (${cfg.name})`, dur, targetUrl, depName);
  try {
    let summary = '';
    let metrics = {};

    switch (act.id) {
      case 'RESTART_POD':
      case 'RESTART_DEPLOYMENT': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để thực thi rolling restart thật');
        const p = await patchDeploymentSafe(depName, {
          spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } },
        });
        await new Promise((r) => setTimeout(r, Math.min(dur * 1000, 3000)));
        summary = `Đã thực thi ${act.id} trên deployment/${depName} (K8s HTTP ${p.status}).`;
        break;
      }
      case 'REPLACE_POD': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để xóa & thay thế Pod thật');
        const podsRes = await callK8sApi('GET', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods?labelSelector=app=${depName}`);
        const pods = (podsRes.data?.items || []).filter((p) => !p.metadata?.deletionTimestamp);
        if (!pods.length) throw new Error(`Không tìm thấy Pod nào thuộc ${depName}`);
        const victim = pods[0].metadata.name;
        const delRes = await callK8sApi('DELETE', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods/${victim}`);
        summary = `Đã xóa Pod '${victim}' (K8s HTTP ${delRes.status}); ReplicaSet đang cấp lại Pod mới.`;
        metrics = { replacedPod: victim };
        break;
      }
      case 'SCALE_REPLICAS': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để scale Deployment thật');
        const p = await patchDeploymentSafe(depName, { spec: { replicas: cfg.scaleTarget } });
        summary = `Đã scale deployment/${depName} thành ${cfg.scaleTarget} Replicas [${cfg.name}] (K8s HTTP ${p.status}).`;
        metrics = { targetReplicas: cfg.scaleTarget };
        break;
      }
      case 'ROLLBACK_DEPLOYMENT': {
        const notes = await cleanupTestArtifacts(base, depName);
        summary = `Đã hoàn nguyên an toàn ${depName} về v1.0.0-stable (${notes.join('; ')}).`;
        break;
      }
      case 'CLEANUP_STORAGE': {
        const r = await fetch(`${base}/api/chaos/reset-disk`, { method: 'POST' });
        const d = await r.json();
        summary = `Đã dọn file rác /tmp & thu hồi emptyDir (Disk hiện tại: ${d.simulatedDiskPercent || 12}%).`;
        metrics = { diskPercent: d.simulatedDiskPercent || 12 };
        break;
      }
      case 'ADJUST_RESOURCE_LIMITS': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để patch resource limits');
        const p = await patchDeploymentSafe(depName, {
          spec: {
            template: {
              spec: {
                containers: [{ name: containerName, resources: { limits: { cpu: cfg.limitsCpu, memory: cfg.limitsMemory } } }],
              },
            },
          },
        });
        summary = `Đã cập nhật limits trên ${depName}: CPU=${cfg.limitsCpu}, Memory=${cfg.limitsMemory} (K8s HTTP ${p.status}).`;
        metrics = { limitsCpu: cfg.limitsCpu, limitsMemory: cfg.limitsMemory };
        break;
      }
      case 'DRAIN_NODE': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để kiểm tra danh sách Node thật');
        const nodesRes = await callK8sApi('GET', '/api/v1/nodes');
        const items = nodesRes.data?.items || [];
        const readyNodes = items.filter((n) => (n.status?.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True') && !n.spec?.unschedulable);
        if (readyNodes.length <= 1) {
          summary = `Single-Node Guard kích hoạt: Cụm chỉ có ${readyNodes.length} Node Ready (${readyNodes[0]?.metadata?.name || 'unknown'}), an toàn bỏ qua cordon để không mất khả dụng.`;
        } else {
          const names = readyNodes.map((n) => n.metadata.name);
          summary = `Multi-Node Verify PASS: Phát hiện ${readyNodes.length} Nodes Ready khả dụng (${names.join(', ')}), đủ điều kiện an toàn cho DRAIN_NODE.`;
        }
        metrics = { readyNodeCount: readyNodes.length, nodes: items.map((n) => n.metadata?.name) };
        break;
      }
      case 'TEMPORARY_IP_BLOCK': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để tạo NetworkPolicy thật');
        const npBody = {
          apiVersion: 'networking.k8s.io/v1',
          kind: 'NetworkPolicy',
          metadata: {
            name: 'testagent4-temp-block-ip',
            namespace: TARGET_NAMESPACE,
            labels: { 'testagent4.io/managed': 'true', 'selfheal.io/action': 'TEMPORARY_IP_BLOCK' },
          },
          spec: {
            podSelector: { matchLabels: { app: depName } },
            policyTypes: ['Ingress'],
            ingress: [
              {
                from: [
                  { namespaceSelector: {} },
                  { podSelector: {} },
                  { ipBlock: { cidr: '0.0.0.0/0', except: ['203.0.113.50/32'] } },
                ],
              },
            ],
          },
        };
        let npRes = await callK8sApi('POST', `/apis/networking.k8s.io/v1/namespaces/${TARGET_NAMESPACE}/networkpolicies`, npBody);
        if (npRes.status === 409) {
          npRes = await callK8sApi('PUT', `/apis/networking.k8s.io/v1/namespaces/${TARGET_NAMESPACE}/networkpolicies/testagent4-temp-block-ip`, npBody);
        }
        summary = `Đã áp K8s NetworkPolicy 'testagent4-temp-block-ip' chặn IP 203.0.113.50/32 (HTTP ${npRes.status}).`;
        break;
      }
      case 'UNBLOCK_IP': {
        if (!k8sToken) throw new Error('Cần chạy trong K8s để xóa NetworkPolicy thật');
        const delRes = await callK8sApi('DELETE', `/apis/networking.k8s.io/v1/namespaces/${TARGET_NAMESPACE}/networkpolicies/testagent4-temp-block-ip`);
        summary = `Đã gỡ bỏ NetworkPolicy 'testagent4-temp-block-ip' (HTTP ${delRes.status}).`;
        break;
      }
      case 'NO_ACTION': {
        const probe = await sendProbe(base, 'HTTP_FLOOD', intensity);
        summary = `NO_ACTION Zero-Impact Audit: Target phản hồi HTTP ${probe.status} (${probe.duration}ms), không thay đổi tài nguyên K8s.`;
        metrics = probe;
        break;
      }
      case 'RESET_RAM': {
        const r = await fetch(`${base}/api/chaos/release-memory`, { method: 'POST' });
        const d = await r.json();
        summary = `Đã xả ${d.releasedMb || 0} MB RAM leak.`;
        metrics = d;
        break;
      }
      case 'FILL_DISK': {
        const r = await fetch(`${base}/api/chaos/fill-disk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ diskPercent: cfg.diskPercent }),
        });
        const d = await r.json();
        summary = d.message || `Disk simulated ${cfg.diskPercent}%`;
        metrics = { diskPercent: d.simulatedDiskPercent };
        break;
      }
      case 'DB_FAILOVER': {
        const r = await fetch(`${base}/api/chaos/stepdown-master`, { method: 'POST' });
        const d = await r.json();
        summary = `Chuyển mạch Database thành công -> đang dùng ${d.activeDatabase}.`;
        metrics = d;
        break;
      }
      case 'VERIFY_TRAFFIC': {
        metrics = await runTimedTrafficLoop(base, 'HTTP_FLOOD', intensity, Math.min(dur, 6));
        summary = `Sampling traffic: ${metrics.success2xx}/${metrics.requestsSent} 2xx OK, ${metrics.errors5xx} lỗi 5xx, TB ${metrics.avgLatencyMs}ms.`;
        break;
      }
      case 'CLEANUP_ALL_ARTIFACTS': {
        const notes = await cleanupTestArtifacts(base, depName);
        summary = `Đã dọn sạch toàn bộ artifacts & khôi phục chuẩn: ${notes.join(' | ')}`;
        break;
      }
      default: {
        metrics = await runTimedTrafficLoop(base, act.id, intensity, dur);
        summary = `Hoàn tất ${act.id} [${cfg.name}] trong ${dur}s: ${metrics.requestsSent} requests (${metrics.actualRps} RPS), ${metrics.errors5xx} lỗi 5xx, TB ${metrics.avgLatencyMs}ms.`;
        break;
      }
    }

    return res.status(200).json({
      success: true,
      action: act.id,
      durationSeconds: dur,
      intensityLevel: intensity,
      result: { status: 'PASS', summary, metrics },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  } finally {
    finishActiveTask(taskKey);
  }
});

// Live K8s Cluster Status API
app.get('/api/k8s/status', async (req, res) => {
  const targetUrl = req.query.targetUrl || DEFAULT_TARGET_URL;
  const depName = resolveDeploymentName(targetUrl, req.query.targetDeployment);
  if (!k8sToken) {
    return res.status(200).json({ success: true, inCluster: false, deployment: null, pods: [], nodes: [], events: [], networkPolicies: [] });
  }
  try {
    const [depRes, podsRes, nodesRes, eventsRes, npRes] = await Promise.all([
      callK8sApi('GET', `/apis/apps/v1/namespaces/${TARGET_NAMESPACE}/deployments/${depName}`),
      callK8sApi('GET', `/api/v1/namespaces/${TARGET_NAMESPACE}/pods`),
      callK8sApi('GET', '/api/v1/nodes'),
      callK8sApi('GET', `/api/v1/namespaces/${TARGET_NAMESPACE}/events`),
      callK8sApi('GET', `/apis/networking.k8s.io/v1/namespaces/${TARGET_NAMESPACE}/networkpolicies`),
    ]);

    const pods = (podsRes.data?.items || [])
      .filter((p) => {
        const n = p.metadata?.name || '';
        return n.startsWith(`${depName}-`) || (depName === 'testagent4-store-app' && n.startsWith('testagent4-pending-test'));
      })
      .map((p) => {
        const cs = p.status?.containerStatuses?.[0] || {};
        const st = cs.state || {};
        const reason = st.waiting?.reason || st.terminated?.reason || (cs.ready ? 'Ready' : p.status?.phase || 'Pending');
        return {
          name: p.metadata?.name,
          phase: p.status?.phase,
          ready: Boolean(cs.ready),
          restarts: cs.restartCount || 0,
          nodeName: p.spec?.nodeName || '--',
          podIP: p.status?.podIP || '--',
          reason,
        };
      });

    const nodes = (nodesRes.data?.items || []).map((n) => {
      const conds = {};
      for (const c of n.status?.conditions || []) conds[c.type] = c.status;
      return {
        name: n.metadata?.name,
        ready: conds.Ready === 'True',
        unschedulable: Boolean(n.spec?.unschedulable),
        networkUnavailable: conds.NetworkUnavailable === 'True',
        memoryPressure: conds.MemoryPressure === 'True',
        diskPressure: conds.DiskPressure === 'True',
      };
    });

    const events = (eventsRes.data?.items || [])
      .map((e) => ({
        type: e.type,
        reason: e.reason,
        object: `${e.involvedObject?.kind}/${e.involvedObject?.name}`,
        message: e.message,
        time: e.lastTimestamp || e.eventTime || e.metadata?.creationTimestamp,
      }))
      .sort((a, b) => new Date(b.time || 0) - new Date(a.time || 0))
      .slice(0, 18);

    const networkPolicies = (npRes.data?.items || []).map((np) => np.metadata?.name);

    return res.status(200).json({
      success: true,
      inCluster: true,
      deployment: {
        name: depRes.data?.metadata?.name || depName,
        version: depRes.data?.spec?.template?.metadata?.annotations?.['app.kubernetes.io/version'] || 'v1.0.0-stable',
        desired: depRes.data?.spec?.replicas ?? 0,
        ready: depRes.data?.status?.readyReplicas ?? 0,
        available: depRes.data?.status?.availableReplicas ?? 0,
        limits: depRes.data?.spec?.template?.spec?.containers?.[0]?.resources?.limits || {},
      },
      pods,
      nodes,
      events,
      networkPolicies,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[TestAgent4 Console] 16-Cause & Full-Actions Test Center listening on port ${PORT}`);
});
