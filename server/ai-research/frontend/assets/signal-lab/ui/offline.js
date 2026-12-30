import { launch } from "./app.js?v=disagreements1";
export function openResearch(code) {
  const root = document.getElementById("investment-lab");
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const worker = new Worker(url);
    const ui = launch(root, { worker, owner: "offline", offline: true });
    window.addEventListener("pagehide", (event) => {
      if (!event.persisted) {
        ui.destroy();
        URL.revokeObjectURL(url);
      }
    });
  } catch {
    URL.revokeObjectURL(url);
    root.textContent = "当前浏览器禁止本地计算。请将整个 HTML 文件下载到本机，再用新版 Chrome、Edge 或 Safari 打开。";
  }
}
