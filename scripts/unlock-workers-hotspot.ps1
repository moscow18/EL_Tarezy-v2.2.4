#Requires -RunAsAdministrator
$ErrorActionPreference = 'Continue'

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  EL-TARZY - Unlock Workers Hotspot (Restore Net)    " -ForegroundColor Cyan
Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host ""

foreach ($name in @('EL-TARZY Block Workers DNS UDP', 'EL-TARZY Block Workers DNS TCP')) {
    if (Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue) {
        Remove-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
        Write-Host "[OK] Removed rule: $name" -ForegroundColor Green
    }
}

$hs = Get-NetIPAddress -IPAddress '192.168.137.1' -AddressFamily IPv4 -ErrorAction SilentlyContinue
if ($hs) {
    foreach ($addr in $hs) {
        Set-NetIPInterface -InterfaceIndex $addr.InterfaceIndex -AddressFamily IPv4 -Forwarding Enabled
        Write-Host ("[OK] Re-enabled internet forwarding on adapter: " + $addr.InterfaceAlias) -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "DONE! Hotspot internet forwarding restored." -ForegroundColor Green
