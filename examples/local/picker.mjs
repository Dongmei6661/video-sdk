import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function pickPath(kind) {
  if (!["folder", "archive"].includes(kind)) throw new Error("Unknown picker.");
  const folder = kind === "folder";
  let command, args;
  if (process.platform === "win32") {
    const dialog = folder
      ? "$d = New-Object System.Windows.Forms.FolderBrowserDialog; $property = 'SelectedPath'"
      : "$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Filter = 'Promeo archives (*.prompthon.zip)|*.prompthon.zip|ZIP (*.zip)|*.zip'; $property = 'FileName'";
    command = "powershell.exe";
    args = ["-NoProfile", "-STA", "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
      dialog + "; $owner = New-Object System.Windows.Forms.Form; $owner.TopMost = $true; try { if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Write($d.$property) } } finally { $d.Dispose(); $owner.Dispose() }"];
  } else if (process.platform === "darwin") {
    command = "osascript";
    args = ["-e", "try", "-e", "return POSIX path of (choose " + (folder ? "folder" : "file") + ")", "-e", "on error number -128", "-e", 'return ""', "-e", "end try"];
  } else {
    command = "zenity";
    args = ["--file-selection", folder ? "--directory" : "--file-filter=*.zip"];
  }
  try {
    const { stdout } = await run(command, args, { windowsHide: true });
    return stdout.replace(/[\r\n]+$/, "") || null;
  } catch (error) {
    if (command === "zenity" && error.code === 1 && !error.stderr) return null;
    throw new Error("Could not open the system picker. Enter the path manually.");
  }
}
