export default {
  auth: {
    switchWorkspace: {
      busy: '请先完成或停止当前回复，再切换工作区。',
      notLoggedIn: '尚未登录 Kimi Code。',
    },
  },
  runtime: {
    closed: 'Kimi 运行时已关闭。',
    sessionWorkDirMismatch: '所选会话属于另一个工作目录。',
  },
  turn: {
    endedWithReason: '对话结束，原因：{{reason}}',
  },
} as const;
