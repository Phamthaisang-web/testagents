# cleanup.ps1 - Remove testagent4 deployments, RBAC, and temp test artifacts cleanly
# Leaves testagent3 (30895/30896) and mongodb completely untouched.

$ErrorActionPreference = "Continue"
Write-Host ">>> Cleaning up testagent4 resources in namespace 'test-lab'..." -ForegroundColor Yellow

kubectl delete pod testagent4-pending-test -n test-lab --ignore-not-found
kubectl delete networkpolicy testagent4-temp-block-ip -n test-lab --ignore-not-found
kubectl delete -f "$PSScriptRoot\console-deployment.yaml" --ignore-not-found
kubectl delete -f "$PSScriptRoot\target-deployment.yaml" --ignore-not-found
kubectl delete -f "$PSScriptRoot\rbac.yaml" --ignore-not-found

Write-Host ">>> testagent4 cleanup complete." -ForegroundColor Green
