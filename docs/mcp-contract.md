# MCP合同与验证
端点：http://127.0.0.1:3001/mcp
协议：官方TypeScript SDK 1.x，Streamable HTTP（无状态、JSON响应）。另有 npm run mcp:stdio。
HTTP调用需要Mock会话的Bearer令牌。stdio通过MCP_USER_ID选择演示用户（默认U-018）。

## 查询
search_customers、get_customer、get_customer_organization、list_contacts、list_leads、get_lead、list_opportunities、get_opportunity、list_lead_progress、list_opportunity_progress、list_business_activities、list_tasks、list_customer_news、list_meeting_records、list_evidence_documents、get_records_by_refs。

列表输入：customerId、scope、query、stage、status、cursor、limit（最多30）。
单条输入：id。来源查询：ids（最多30）。
结果：status、records、recordRefs、nextCursor、total（列表）、requestId、asOf。

## 创建
create_task、create_business_activity、create_lead_progress、create_opportunity_progress。
输入：scope、fields、confirmationToken。
确认凭证由应用在用户确认草稿后发放，与身份、对象、草稿版本、字段及工具绑定。
重试凭证使用同一结果账本，不重复创建。字段不匹配或草稿已变更时拒绝。

不提供改阶段、完成待办、创建商机、发送邮件等Agent工具。

## 项目空间界面工具（opencode-workspace 插件用）
供项目空间界面调用，用户在界面上点击即视为确认，不经过确认卡；写入类均标 `write:true`，本系统 Agent 不可见、不可调用。
查询：list_my_tasks（当前用户负责的待办，跨客户）、get_opportunity_by_group（按钉钉群 ID 查商机）、list_group_bindings（我可见的商机 ↔ 钉钉群绑定）。
商机 ↔ 钉钉群绑定：存在商机的 dingtalkGroupId 上，经 update_opportunity 设置；一个群只能绑一个商机，一个商机只能绑一个群，传空字符串解绑；同时记录 dingtalkGroupBoundAt / dingtalkGroupBoundBy。
写入：update_opportunity、update_task、create_task_from_ui、create_customer、update_customer、create_lead、update_lead、create_opportunity、create_business_activity_from_ui、update_business_activity。
输入：创建 `{fields, requestId?}`、修改 `{id, fields, requestId?}`；create_task_from_ui 为 `{title, relatedId, assigneeId?, description?, dueAt?, priority?, requestId?}`。
字段白名单按对象类型限定，不能改负责人归属、客户归属、身份字段；商机阶段限 S1–S8；待办状态只有负责人可改。
requestId 幂等：同一用户同一 requestId 重复调用返回首次结果（插件离线补发依赖此规则）。
测试：tests/workspace-ui-tools.test.ts。
工具错误包括FORBIDDEN、NOT_FOUND、INVALID_ARGUMENT、TIMEOUT、UPSTREAM_UNAVAILABLE、CONFLICT、UNSUPPORTED_CAPABILITY。

## 实测
自动集成测试启动真实临时HTTP MCP服务并用官方Client连接，验证查询、创建与回查、越权、伪造确认、重复提交、响应丢失及工具故障。
stdio入口可启动；外部Inspector交互未纳入本轮浏览器测试。

