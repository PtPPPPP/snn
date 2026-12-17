export type Activity = {
  code: string;
  title: string;
  detail: string;
};

export const activities: Activity[] = [
  {
    code: "LEARN / 01",
    title: "技术小课",
    detail: "成员轮流分享 AI、机器人与工程工具，20 分钟讲清一个可复用方法。",
  },
  {
    code: "BUILD / 02",
    title: "项目冲刺",
    detail: "以 2–4 周为周期组队交付，从需求、Demo 到复盘，留下公开作品。",
  },
  {
    code: "CONNECT / 03",
    title: "开放交流",
    detail: "邀请老师、学长与行业伙伴交流，让学习路径连接比赛、科研与职业方向。",
  },
];
