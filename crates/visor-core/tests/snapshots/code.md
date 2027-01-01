# Code sample

A made-up page for checking code colors.

```powershell
# Build and install the test copy
$env:VISOR_INSTANCE = "test-$Name"
Get-ChildItem -Path C:\Temp -Filter *.md | Where-Object { $_.Length -gt 10KB }
[string]$note = @"
Built $($build.Version) on $(Get-Date)
"@
if ($result -eq $null) { exit 1 } else { Write-Host 'done' -ForegroundColor Green }
```

```sql
SELECT id, name FROM plant WHERE status = 'THIRSTY' AND created > '2026-01-01';
```

```ts
const tabs: Tab[] = state.tabs.filter((t) => t.path !== null);
```

| Step | What |
|---|---|
| 1 | Build |
| 2 | Install |

> [!WARNING]
> Close Visor before installing.
