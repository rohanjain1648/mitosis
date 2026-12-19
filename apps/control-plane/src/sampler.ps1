# Mitosis process sampler. Reads comma-separated root PIDs from stdin (one line per update) and,
# every second, prints one JSON line per root: CPU seconds and working set summed over its process tree.
# Trees come from Win32_Process.ParentProcessId, refreshed every 5 s. Exits when stdin closes.
$ErrorActionPreference = 'SilentlyContinue'
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$roots = @()
$children = @{}
$lastTree = [datetime]::MinValue
# Console.In.ReadLineAsync blocks on Windows PowerShell 5.1, so read the raw stream on the thread pool.
$stdin = [Console]::OpenStandardInput()
$buf = New-Object byte[] 4096
$text = ''
$pending = $stdin.ReadAsync($buf, 0, $buf.Length)

function Get-Tree([int]$root) {
  $all = New-Object System.Collections.Generic.List[int]
  $queue = New-Object System.Collections.Generic.Queue[int]
  $queue.Enqueue($root)
  while ($queue.Count -gt 0) {
    $p = $queue.Dequeue()
    if ($all.Contains($p)) { continue }
    $all.Add($p)
    if ($children.ContainsKey($p)) { foreach ($c in $children[$p]) { $queue.Enqueue($c) } }
  }
  return $all
}

while ($true) {
  while ($pending.IsCompleted) {
    $n = $pending.Result
    if ($n -le 0) { exit 0 }
    $text += [System.Text.Encoding]::ASCII.GetString($buf, 0, $n)
    $nl = $text.LastIndexOf([char]10)
    if ($nl -ge 0) {
      $lines = $text.Substring(0, $nl).Split([char]10)
      $text = $text.Substring($nl + 1)
      $line = $lines[$lines.Length - 1].Trim()
      $roots = @($line.Split(',') | Where-Object { $_ -match '^\d+$' } | ForEach-Object { [int]$_ })
      $lastTree = [datetime]::MinValue
    }
    $pending = $stdin.ReadAsync($buf, 0, $buf.Length)
  }
  if ($roots.Count -gt 0) {
    if (((Get-Date) - $lastTree).TotalSeconds -ge 5) {
      $children = @{}
      foreach ($p in (Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId)) {
        $pp = [int]$p.ParentProcessId
        if (-not $children.ContainsKey($pp)) { $children[$pp] = New-Object System.Collections.Generic.List[int] }
        $children[$pp].Add([int]$p.ProcessId)
      }
      $lastTree = Get-Date
    }
    foreach ($root in $roots) {
      $ids = Get-Tree $root
      $procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
      if (-not $procs) { continue }
      $cpu = 0.0
      $ws = [long]0
      foreach ($pr in $procs) { $cpu += $pr.TotalProcessorTime.TotalSeconds; $ws += $pr.WorkingSet64 }
      [Console]::Out.WriteLine('{"pid":' + $root + ',"cpuSeconds":' + $cpu.ToString('R', $inv) + ',"workingSet":' + $ws + '}')
    }
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds 1000
}
