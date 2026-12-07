# UDP Sanity - always-on-top alert window for Windows / RDP.
# Chrome cannot show notifications on http:// (blocked). This script runs ON YOUR PC,
# polls the dashboard API, and shows a TopMost window over other applications.
#
# Run (PowerShell, from this folder):
#   powershell -STA -ExecutionPolicy Bypass -File .\udp-desktop-overlay.ps1 -BaseUrl "http://10.14.59.132:4000" -Username admin
#
# Leave this window running (you can minimize it). Alerts pop above other apps.

param(
  [string]$BaseUrl = "http://10.14.59.132:4000",
  [string]$Username = "admin",
  [string]$Password = "",
  [int]$PollSeconds = 20
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class UdpWin32 {
  [DllImport("user32.dll")]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@

if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne "STA") {
  Write-Host "Restarting in STA mode (required for the overlay window)..."
  $argList = @(
    "-STA", "-ExecutionPolicy", "Bypass", "-File", $PSCommandPath,
    "-BaseUrl", $BaseUrl, "-Username", $Username, "-PollSeconds", "$PollSeconds"
  )
  if ($Password) { $argList += @("-Password", $Password) }
  Start-Process -FilePath "powershell.exe" -ArgumentList $argList
  exit 0
}

$BaseUrl = $BaseUrl.TrimEnd("/")
if (-not $Password) {
  $sec = Read-Host "Password for $Username" -AsSecureString
  $Password = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  )
}

function Invoke-Api {
  param([string]$Method, [string]$Path, $Body = $null, [string]$Token = $null)
  $headers = @{ "Content-Type" = "application/json" }
  if ($Token) { $headers["Authorization"] = "Bearer $Token" }
  $uri = "$BaseUrl/api$Path"
  if ($Body -ne $null) {
    $json = $Body | ConvertTo-Json -Compress -Depth 6
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -Body $json
  }
  return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers
}

function Get-Cell($row, [string]$col) {
  if (-not $row -or -not $col) { return $null }
  $p = $row.PSObject.Properties | Where-Object { $_.Name -eq $col } | Select-Object -First 1
  if ($p) { return $p.Value }
  $p = $row.PSObject.Properties | Where-Object { $_.Name -ieq $col } | Select-Object -First 1
  if ($p) { return $p.Value }
  return $null
}

function Test-Op([double]$v, [string]$op, [double]$t) {
  switch ($op) {
    ">=" { return $v -ge $t }
    "<=" { return $v -le $t }
    ">"  { return $v -gt $t }
    "<"  { return $v -lt $t }
    default { return $false }
  }
}

function Get-Breach {
  param($Scenario, $Rows)
  if (-not $Rows -or $Rows.Count -eq 0) { return $null }
  $onWarn = [bool]$Scenario.alert_on_warning
  $onCrit = [bool]$Scenario.alert_on_critical
  if (-not $onWarn -and -not $onCrit) { return $null }
  $desk = [bool]$Scenario.alert_desktop_enabled
  if (-not $desk) { return $null }

  $level = "ok"
  $summary = ""

  $cfg = $Scenario.table_config
  if ($cfg -is [string] -and $cfg) {
    try { $cfg = $cfg | ConvertFrom-Json } catch { $cfg = $null }
  }
  $rules = @()
  if ($cfg -and $cfg.columnThresholds) { $rules = @($cfg.columnThresholds) }

  if ($Scenario.chart_type -eq "table" -and $rules.Count -gt 0) {
    foreach ($row in @($Rows)) {
      foreach ($rule in $rules) {
        $cols = @()
        if ($rule.columns) { $cols = @($rule.columns) }
        elseif ($rule.column) { $cols = @($rule.column) }
        $dirOp = if ($rule.direction -eq "below") { "<=" } else { ">=" }
        foreach ($col in $cols) {
          $raw = Get-Cell $row $col
          $n = 0.0
          if (-not [double]::TryParse([string]$raw, [ref]$n)) { continue }
          if ($null -ne $rule.critical -and $rule.critical -ne "") {
            $op = if ($rule.criticalOperator) { $rule.criticalOperator } else { $dirOp }
            if ((Test-Op $n $op ([double]$rule.critical)) -and $onCrit) {
              return @{ Level = "critical"; Summary = "Column $col = $n breached critical $($rule.critical)." }
            }
          }
          if ($null -ne $rule.warning -and $rule.warning -ne "") {
            $op = if ($rule.warningOperator) { $rule.warningOperator } else { $dirOp }
            if ((Test-Op $n $op ([double]$rule.warning)) -and $onWarn -and $level -ne "critical") {
              $level = "warning"
              $summary = "Column $col = $n breached warning $($rule.warning)."
            }
          }
        }
      }
    }
    if ($level -ne "ok") { return @{ Level = $level; Summary = $summary } }
  }

  $vf = $Scenario.value_field
  if (-not $vf) {
    $names = @($Rows[0].PSObject.Properties.Name)
    $vf = $names | Where-Object { $_ -match "VALUE|COUNT|CNT|TOTAL|PENDING" } | Select-Object -First 1
    if (-not $vf -and $names.Count -gt 1) { $vf = $names[1] }
    elseif (-not $vf) { $vf = $names[0] }
  }
  $rawV = Get-Cell $Rows[0] $vf
  $v = 0.0
  if (-not [double]::TryParse([string]$rawV, [ref]$v)) { return $null }
  $dir = if ($Scenario.threshold_direction) { $Scenario.threshold_direction } else { "above" }
  $unit = if ($Scenario.unit) { " $($Scenario.unit)" } else { "" }
  if ($null -ne $Scenario.threshold_critical -and "$($Scenario.threshold_critical)" -ne "" -and $onCrit) {
    $hit = if ($dir -eq "below") { $v -le [double]$Scenario.threshold_critical } else { $v -ge [double]$Scenario.threshold_critical }
    if ($hit) {
      return @{ Level = "critical"; Summary = "Value $v$unit vs critical $($Scenario.threshold_critical)$unit." }
    }
  }
  if ($null -ne $Scenario.threshold_warning -and "$($Scenario.threshold_warning)" -ne "" -and $onWarn) {
    $hit = if ($dir -eq "below") { $v -le [double]$Scenario.threshold_warning } else { $v -ge [double]$Scenario.threshold_warning }
    if ($hit) {
      return @{ Level = "warning"; Summary = "Value $v$unit vs warning $($Scenario.threshold_warning)$unit." }
    }
  }
  return $null
}

Write-Host "Logging in to $BaseUrl ..."
$login = Invoke-Api -Method POST -Path "/auth/login" -Body @{ username = $Username; password = $Password }
$token = $login.token
if (-not $token) { throw "Login failed" }
Write-Host "Logged in as $($login.user.username)"

$acked = @{}
$ignoredUntil = @{}
$script:alerts = @()
$script:lastAlertIds = ""
$blinkOn = $false

$form = New-Object System.Windows.Forms.Form
$form.Text = "UDP Sanity alerts"
$form.Size = New-Object System.Drawing.Size(460, 280)
$form.StartPosition = "Manual"
$form.TopMost = $true
$form.TopLevel = $true
$form.ShowInTaskbar = $true
$form.FormBorderStyle = "FixedToolWindow"
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object System.Drawing.Point(($wa.Right - 480), ($wa.Top + 40))
$form.BackColor = [System.Drawing.Color]::White

$title = New-Object System.Windows.Forms.Label
$title.Dock = "Top"
$title.Height = 36
$title.TextAlign = "MiddleLeft"
$title.Padding = New-Object System.Windows.Forms.Padding(8, 0, 0, 0)
$title.Font = New-Object System.Drawing.Font("Segoe UI", 11, [System.Drawing.FontStyle]::Bold)
$title.Text = "Watching thresholds..."
$form.Controls.Add($title)

$list = New-Object System.Windows.Forms.ListBox
$list.Dock = "Fill"
$list.Font = New-Object System.Drawing.Font("Segoe UI", 9)
$form.Controls.Add($list)

$panel = New-Object System.Windows.Forms.FlowLayoutPanel
$panel.Dock = "Bottom"
$panel.Height = 44
$panel.FlowDirection = "LeftToRight"
$form.Controls.Add($panel)
$list.BringToFront()

function Get-SelectedId {
  if ($list.SelectedIndex -lt 0 -or $script:alerts.Count -eq 0) { return $null }
  return $script:alerts[$list.SelectedIndex].Id
}

$btnAck = New-Object System.Windows.Forms.Button
$btnAck.Text = "Acknowledge"
$btnAck.Width = 110
$btnAck.Add_Click({
  $id = Get-SelectedId
  if ($id) { $acked[$id] = $true; $form.Tag = "refresh" }
})
$panel.Controls.Add($btnAck)

$btnIgn = New-Object System.Windows.Forms.Button
$btnIgn.Text = "Ignore 60m"
$btnIgn.Width = 100
$btnIgn.Add_Click({
  $id = Get-SelectedId
  if ($id) { $ignoredUntil[$id] = (Get-Date).AddMinutes(60); $form.Tag = "refresh" }
})
$panel.Controls.Add($btnIgn)

$btnOpen = New-Object System.Windows.Forms.Button
$btnOpen.Text = "Open widget"
$btnOpen.Width = 110
$btnOpen.Add_Click({
  if ($list.SelectedIndex -lt 0) { return }
  $a = $script:alerts[$list.SelectedIndex]
  $url = "$BaseUrl/dashboard?focus=$([uri]::EscapeDataString($a.Id))&category=$([uri]::EscapeDataString($a.Category))"
  Start-Process $url
})
$panel.Controls.Add($btnOpen)

function Bring-ForceFront {
  if (-not $form.IsHandleCreated) { return }
  if ($form.WindowState -eq [System.Windows.Forms.FormWindowState]::Minimized) {
    $form.WindowState = [System.Windows.Forms.FormWindowState]::Normal
  }
  $form.Visible = $true
  $form.TopMost = $false
  $form.TopMost = $true
  $hwnd = $form.Handle
  $top = [IntPtr](-1)
  $flags = 0x0001 -bor 0x0002 -bor 0x0040
  [void][UdpWin32]::ShowWindow($hwnd, 9)
  [void][UdpWin32]::SetWindowPos($hwnd, $top, 0, 0, 0, 0, $flags)
  [void][UdpWin32]::SetForegroundWindow($hwnd)
  $form.BringToFront()
  $form.Activate()
}

function Update-Alerts {
  try {
    $scenarios = @(Invoke-Api -Method GET -Path "/scenarios" -Token $token)
    $found = @()
    foreach ($s in $scenarios) {
      if (-not $s.enabled) { continue }
      try {
        $run = Invoke-Api -Method POST -Path "/scenarios/$($s.id)/run" -Token $token -Body @{}
      } catch { continue }
      if (-not $run.ok) { continue }
      $breach = Get-Breach -Scenario $s -Rows @($run.rows)
      if (-not $breach) {
        $acked.Remove($s.id) | Out-Null
        continue
      }
      if ($acked.ContainsKey($s.id)) { continue }
      if ($ignoredUntil.ContainsKey($s.id) -and (Get-Date) -lt $ignoredUntil[$s.id]) { continue }
      $found += @{
        Id = $s.id
        Name = $s.name
        Category = $(if ($s.category) { $s.category } else { "General" })
        Level = $breach.Level
        Summary = $breach.Summary
      }
    }
    $script:alerts = $found
    $list.Items.Clear()
    foreach ($a in $found) {
      $line = "[{0}] {1} - {2}" -f $a.Level.ToUpper(), $a.Name, $a.Summary
      [void]$list.Items.Add($line)
    }
    $ids = (@($found | ForEach-Object { $_.Id }) | Sort-Object) -join ","
    if ($found.Count -gt 0) {
      $title.Text = "$($found.Count) threshold breach(es) - this window stays above other apps"
      if (-not $form.Visible) { $form.Show() }
      $form.WindowState = "Normal"
      Bring-ForceFront
    } else {
      $title.Text = "No active breaches  |  $BaseUrl"
      $form.BackColor = [System.Drawing.Color]::White
    }
    $script:lastAlertIds = $ids
  } catch {
    $title.Text = "Poll error: $($_.Exception.Message)"
  }
}

$poll = New-Object System.Windows.Forms.Timer
$poll.Interval = [Math]::Max(10, $PollSeconds) * 1000
$poll.Add_Tick({ Update-Alerts })
$poll.Start()

$blink = New-Object System.Windows.Forms.Timer
$blink.Interval = 700
$blink.Add_Tick({
  if ($script:alerts.Count -eq 0) { return }
  $script:blinkOn = -not $script:blinkOn
  if ($script:blinkOn) {
    $form.BackColor = [System.Drawing.Color]::FromArgb(254, 226, 226)
  } else {
    $form.BackColor = [System.Drawing.Color]::FromArgb(255, 247, 237)
  }
  Bring-ForceFront
})
$blink.Start()

$form.Add_Shown({ Update-Alerts })
$form.Add_FormClosing({ $poll.Stop(); $blink.Stop() })
[void]$form.ShowDialog()
