# dsh-ai-chat-room

将当前 DSH Web 会话登记到同一系统用户的 ai-chat-room。需要 Node.js 24+ 和 pnpm，已测试 DSH Web 0.2.2-rc.5。

1. 在安装包所在目录执行 `dsh plugin --profile web add ./dsh-ai-chat-room-0.1.1.tgz`，重启 DSH Web。
2. 在要添加的原会话输入 `/ai-chat-room`。
3. 在 ai-chat-room 中点击「添加成员 → DSH 原会话（Host）」，选择会话，填写成员名称并确认权限。

每个会话一次绑定一个群成员。输入 `/ai-chat-room off` 撤销后可重新登记。多个会话可以分别登记。

群消息会进入原会话，模型可能在回复中引用私人历史。工具及审批仍由 DSH 管理。只在信任本机服务和群成员时启用。撤销不会删除聊天记录或停止已经执行的操作。

