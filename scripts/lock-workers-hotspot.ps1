#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  EL-TARZY - Lock Workers Hotspot (App Only, No Net) " -ForegroundColor Cyan
Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Allow El-Tarzy craftsman server port 3737 from Hotspot subnet
$ruleAllow = 'EL-TARZY Allow Workers Port 3737'
if (-not (Get-NetFirewallRule -DisplayName $ruleAllow -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleAllow `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3737 `
        -RemoteAddress 192.168.137.0/24 -Profile Any | Out-Null
    Write-Host "[OK] Allowed TCP port 3737 for workers hotspot." -ForegroundColor Green
} else {
    Write-Host "[OK] Firewall rule for port 3737 already exists." -ForegroundColor Green
}

# 2. Block DNS relay from Hotspot clients so phones never resolve internet domains
$ruleBlockDnsUdp = 'EL-TARZY Block Workers DNS UDP'
$ruleBlockDnsTcp = 'EL-TARZY Block Workers DNS TCP'
if (-not (Get-NetFirewallRule -DisplayName $ruleBlockDnsUdp -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleBlockDnsUdp `
        -Direction Inbound -Action Block -Protocol UDP -LocalPort 53 `
        -RemoteAddress 192.168.137.0/24 -Profile Any | Out-Null
}
if (-not (Get-NetFirewallRule -DisplayName $ruleBlockDnsTcp -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleBlockDnsTcp `
        -Direction Inbound -Action Block -Protocol TCP -LocalPort 53 `
        -RemoteAddress 192.168.137.0/24 -Profile Any | Out-Null
}
Write-Host "[OK] Blocked internet DNS for workers hotspot." -ForegroundColor Green

# 3. Disable IPv4 forwarding on the Windows Mobile Hotspot adapter (192.168.137.1)
#    Phones can still reach 192.168.137.1:3737 (El-Tarzy), but ZERO packets can reach the internet!
$hs = Get-NetIPAddress -IPAddress '192.168.137.1' -AddressFamily IPv4 -ErrorAction SilentlyContinue
if (-not $hs) {
    Write-Host ""
    Write-Host "[!] Mobile Hotspot (192.168.137.1) is NOT running yet!" -ForegroundColor Yellow
    Write-Host "    Please turn ON Windows Mobile Hotspot first, then run this script again." -ForegroundColor Yellow
    Write-Host ""
    exit 1
}

foreach ($addr in $hs) {
    Set-NetIPInterface -InterfaceIndex $addr.InterfaceIndex -AddressFamily IPv4 -Forwarding Disabled
    Write-Host ("[OK] Disabled internet forwarding on adapter: " + $addr.InterfaceAlias) -ForegroundColor Green
}

Write-Host ""
Write-Host "DONE! Workers connected to your Mobile Hotspot can ONLY open:" -ForegroundColor Green
Write-Host "  http://192.168.137.1:3737/worker.html" -ForegroundColor White
Write-Host "Internet (YouTube, TikTok, Facebook, WhatsApp) is 100% BLOCKED for them," -ForegroundColor Green
Write-Host "while THIS PC keeps full internet via its Ethernet cable." -ForegroundColor Green
Write-Host ""
