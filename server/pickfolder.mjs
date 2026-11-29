// Windows 폴더 고르기 창. 허브(Node)가 띄우므로 브라우저로 쓸 때와 데스크톱 앱에서 똑같이 동작합니다.
// 제목과 시작 폴더는 명령 문자열에 끼워 넣지 않고 환경 변수로 넘깁니다.
import { execFile } from "node:child_process";

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = $env:MH_PICK_TITLE
$dlg.ShowNewFolderButton = $true
$start = ($env:MH_PICK_START -replace '/', '\\').TrimEnd('\\')
if ($start -match '^[A-Za-z]:$') { $start += '\\' }
while ($start -and -not (Test-Path -LiteralPath $start -PathType Container)) { $start = Split-Path -Parent $start }
if ($start) { $dlg.SelectedPath = (Resolve-Path -LiteralPath $start).ProviderPath }
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.StartPosition = 'CenterScreen'
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Opacity = 0
$owner.Show()
$owner.Activate()
$result = $dlg.ShowDialog($owner)
$owner.Close()
if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write('PICKED:' + $dlg.SelectedPath) }
`;

let busy = false;

// 고른 폴더 경로를 돌려줍니다. 취소하면 null.
export function pickFolder({ title = "폴더를 고르세요", start = "" } = {}) {
  if (process.platform !== "win32") return Promise.reject(new Error("폴더 고르기 창은 지금 Windows에서만 됩니다."));
  if (busy) return Promise.reject(new Error("폴더 고르기 창이 이미 열려 있습니다."));
  busy = true;
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT],
      {
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
        env: { ...process.env, MH_PICK_TITLE: String(title).slice(0, 200), MH_PICK_START: String(start ?? "").slice(0, 1000) },
      },
      (err, stdout, stderr) => {
        busy = false;
        if (err) return reject(new Error(`폴더 고르기 창을 띄우지 못했습니다: ${(stderr || err.message).trim().slice(0, 300)}`));
        const m = String(stdout).match(/PICKED:(.+)$/s);
        resolve(m ? m[1].trim() : null);
      },
    );
  });
}
