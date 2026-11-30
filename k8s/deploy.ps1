# deploy.ps1 - Automated Build & Deployment for testagent4
# Standalone suite in namespace test-lab (NodePort 30897 & 30898) — does NOT touch testagent3 (30895/30896)

$ErrorActionPreference = "Stop"
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " [TESTAGENT4] Building & Deploying 16-Root-Cause Store" -ForegroundColor Cyan
Write-Host "              & Full-Actions Test Console" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$ROOT_DIR = Split-Path -Parent $PSScriptRoot
$TARGET_DIR = Join-Path $ROOT_DIR "target-app"
$CONSOLE_DIR = Join-Path $ROOT_DIR "test-console"

Write-Host "`n>>> [1/6] Ensuring namespace 'test-lab' & dedicated RBAC (testagent4-sa)..." -ForegroundColor Yellow
kubectl create namespace test-lab --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f "$PSScriptRoot\rbac.yaml"

Write-Host "`n>>> [2/6] Building Docker image testagent4-target-store:1.0.0..." -ForegroundColor Yellow
docker build -t testagent4-target-store:1.0.0 -f "$TARGET_DIR\Dockerfile" "$TARGET_DIR"

Write-Host "`n>>> [3/6] Building Docker image testagent4-console:1.0.0..." -ForegroundColor Yellow
docker build -t testagent4-console:1.0.0 -f "$CONSOLE_DIR\Dockerfile" "$CONSOLE_DIR"

Write-Host "`n>>> [4/6] Loading images into Minikube..." -ForegroundColor Yellow
minikube image load testagent4-target-store:1.0.0
minikube image load testagent4-console:1.0.0

Write-Host "`n>>> [5/6] Deploying testagent4-store-app (30897) & testagent4-console-app (30898)..." -ForegroundColor Yellow
kubectl apply -f "$PSScriptRoot\target-deployment.yaml"
kubectl apply -f "$PSScriptRoot\console-deployment.yaml"

Write-Host "`n>>> [6/6] Waiting for rollouts in namespace 'test-lab'..." -ForegroundColor Yellow
kubectl rollout status deployment/testagent4-store-app -n test-lab --timeout=120s
kubectl rollout status deployment/testagent4-console-app -n test-lab --timeout=120s

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host " [SUCCESS] testagent4 deployed cleanly alongside testagent3!" -ForegroundColor Green
Write-Host " --------------------------------------------------------" -ForegroundColor Green
Write-Host " 1. TestAgent4 Target Store App : NodePort 30897" -ForegroundColor White
Write-Host "    Internal: http://testagent4-store-service:8080" -ForegroundColor Gray
Write-Host " 2. TestAgent4 Web Test Console : NodePort 30898" -ForegroundColor White
Write-Host "    Internal: http://testagent4-console-service:8080" -ForegroundColor Gray
Write-Host "==========================================================" -ForegroundColor Green
