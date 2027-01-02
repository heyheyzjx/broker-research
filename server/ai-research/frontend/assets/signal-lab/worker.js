import { Workspace } from "./engine/service.js?v=cb82b375f71a";
const workspace = new Workspace();
self.onmessage = ({ data: { id, type, args } }) => {
  try {
    const value = workspace.handle(type, args, (step, total) => postMessage({ id, progress: [step, total] }));
    postMessage({ id, value });
  } catch (e) {
    postMessage({ id, error: e.name === "ResearchError" ? e.message : "输入或计算异常，请核对格式和参数。" });
  }
};
