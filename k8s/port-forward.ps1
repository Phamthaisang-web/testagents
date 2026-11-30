# port-forward.ps1 - Expose testagent4 Web Console (30898) and Target Store (30897) on localhost
Write-Host ">>> Starting kubectl port-forward for testagent4 (30898 Console & 30897 Target)..." -ForegroundColor Cyan
Write-Host "    Web Console : http://localhost:30898" -ForegroundColor Green
Write-Host "    Target App  : http://localhost:30897" -ForegroundColor Green
Write-Host "    Press Ctrl+C to stop both forwards." -ForegroundColor Gray

$pStore = Start-Process -FilePath "kubectl" -ArgumentList "port-forward","-n","test-lab","svc/testagent4-store-service","30897:8080" -PassThru -NoNewWindow
$pConsole = Start-Process -FilePath "kubectl" -ArgumentList "port-forward","-n","test-lab","svc/testagent4-console-service","30898:8080" -PassThru -NoNewWindow

try {
    Wait-Process -Id @($pStore.Id, $pConsole.Id)
} finally {
    Stop-Process -Id $pStore.Id -Force -ErrorAction SilentlyContinue
    Stop-Process -Id $pConsole.Id -Force -ErrorAction SilentlyContinue
}
