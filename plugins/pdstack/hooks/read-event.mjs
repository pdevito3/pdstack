import process from "node:process";

// Importing node:process opens process.stdin, which puts fd 0 in non-blocking mode, so
// readFileSync(0) fails with EAGAIN when the payload is still arriving.
export async function readHookEvent() {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  return JSON.parse(text || "{}");
}
