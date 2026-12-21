# AniLink-Obsidian
# Copyright (C) 2026 北漠海 (beimohai)
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with this program. If not, see <https://www.gnu.org/licenses/>.

param([string]$Executable)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AniLinkPlayerWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
'@
for ($attempt = 0; $attempt -lt 30; $attempt++) {
  $player = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Executable -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if ($player) {
    $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    [AniLinkPlayerWindow]::ShowWindow($player.MainWindowHandle, 9) | Out-Null
    [AniLinkPlayerWindow]::SetWindowPos($player.MainWindowHandle, [IntPtr]::Zero, $area.X, $area.Y, $area.Width, $area.Height, 0x0040) | Out-Null
    [AniLinkPlayerWindow]::SetForegroundWindow($player.MainWindowHandle) | Out-Null
    break
  }
  Start-Sleep -Milliseconds 250
}
