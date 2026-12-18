// AI 聊天界面共享文案。
// 供 React 版(app/ai/ai-chat.tsx)与测试复用，避免多处不同步。

export const STATUS_LABELS = {
  checking: "正在连接…",
  online: "SNN AI · 在线",
  offline: "SNN AI · 离线",
} as const;

export const STATUS_DETAILS = {
  checking: "正在连接服务",
  ready: "可以开始对话",
  offline: "服务暂未连接，历史对话仍可查看",
} as const;

export const NODE_STATES = {
  ready: "已连接",
  offline: "未连接",
} as const;

export const UNAVAILABLE_REPLY = "SNN AI 节点当前未连接，请稍后再试。";

export const EMPTY_STATE = {
  mark: "SNN AI",
  title: "从一个问题开始。",
  description:
    "拆解一个数学与算法概念、分析刚刚的实验参数，或排查手头的工程代码。把问题带进来，一起找到下一步。",
} as const;

export const SIDEBAR = {
  sectionCode: "历史对话",
  title: "SNN AI",
  description: "理解原理、分析实验、推进工程。",
} as const;

export const THINKING_MODE = {
  label: "深度思考",
  enabled: "深度思考已开启",
  thinking: "思考中…",
  stopped: "思考已停止。",
} as const;

export const CLUB_PRESETS = [
  {
    code: "概念直觉",
    title: "神经网络与数学直觉",
    summary: "用几何图形或小样本例子拆解梯度、偏置与 ReLU 折面",
    prompt: "请用直观的几何与具体数字例子帮我理解下面这个神经网络或数学概念（请补充问题或公式）：\n1. 它解决了什么直观问题；\n2. 关键公式与每一项的含义；\n3. 常见误区或边界条件。",
    thinking: true,
  },
  {
    code: "实验诊断",
    title: "强化学习与控制实验分析",
    summary: "分析火箭着陆状态输入、制动时机、燃料代价或训练记录",
    prompt: "围绕强化学习 / 控制实验（如火箭软着陆、状态输入换算、策略输出或 PPO 更新），帮我分析以下现象与参数问题：",
    thinking: true,
  },
  {
    code: "代码排查",
    title: "代码审查与故障排查",
    summary: "定位报错根因，给出最小修复方案与验证步骤",
    prompt: "帮我排查一段代码或架构问题（请在此粘贴代码或报错信息）：\n1. 先分析根本原因；\n2. 给出最小改动修复方案；\n3. 说明如何验证。",
    thinking: true,
  },
  {
    code: "工程实践",
    title: "AI 项目方案与最小原型",
    summary: "把学习灵感梳理成可运行、可验证的最小可行实验",
    prompt: "我想把一个 AI / 机器人想法拆解成可动手验证的最小可行原型，我的目标与现有条件是：",
    thinking: false,
  },
] as const;
