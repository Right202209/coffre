const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf16Base64(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    bytes.push(unit & 255, unit >> 8);
  }
  let encoded = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    encoded += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)]
      + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=")
      + (i + 2 < bytes.length ? alphabet[c & 63] : "=");
  }
  return encoded;
}

export function powershell(script, args = []) {
  // Windows PowerShell takes UTF-16LE. Pass user paths only as encoded data.
  const parameters = args.map(value =>
    "[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" + utf16Base64(value) + "'))");
  const input = parameters.length ? `$values = @(${parameters.join(",")})\n` : "";
  return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", utf16Base64(input + script)];
}

export function nativeWindows(machine, win, settings) {
  return machine == null && win?.platform === "windows" && !settings?.wsl;
}

export function shellMissing(response) {
  // Only retry when the core reports that sh never started. A failed or
  // timed-out operation may already have changed files.
  if (typeof response !== "string" || response.length > 8192) return false;
  try {
    const value = JSON.parse(response);
    const error = (value.result ?? value).error;
    return typeof error?.message === "string" && /^cannot start sh:.*(?:program not found|os error 2\b)/i.test(error.message);
  } catch { return false; }
}
