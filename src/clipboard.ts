import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
// === 读取 ===

/**
 * 只读一次。GGG 的 overlay 规则：屏幕/剪贴板只允许「每次手动按键读一次」。
 * 所以这里不做 watcher、不做轮询——调用一次，读一次。
 */

export async function readClipboard(): Promise<string> {
  if (process.platform === "win32") {
    const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw";
    try {
      const { stdout } = await exec(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          timeout: 5000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return stdout.replace(/\r\n/g, "\n").trimEnd();
    } catch {
      const { stdout } = await exec("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return stdout.replace(/\r\n/g, "\n").trimEnd();
    }
  }

  if (process.platform === "darwin") {
    const { stdout } = await exec("pbpaste", [], { timeout: 5000 });
    return stdout.trimEnd();
  }

  const attempts: [string, string[]][] = [
    ["wl-paste", ["--no-newline"]],
    ["xclip", ["-o", "-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--output"]],
  ];
  for (const [cmd, args] of attempts) {
    try {
      const { stdout } = await exec(cmd, args, { timeout: 5000 });
      return stdout.trimEnd();
    } catch {
      continue;
    }
  }
  throw new Error("读不到剪贴板：需要 powershell / pbpaste / wl-paste / xclip 之一。");
}
