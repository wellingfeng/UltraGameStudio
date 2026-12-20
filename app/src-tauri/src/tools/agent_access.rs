//! Teach the local agent a read-only catalogue query, without a composer action.
use std::collections::HashMap;
use super::session::Scope;

pub fn guidance(env: Option<&HashMap<String, String>>) -> Option<String> {
    let env = env?;
    let cli = env.get("UGS_TOOLS_CLI").filter(|s| !s.is_empty())?;
    let _ = cli;
    let script = if cfg!(windows) { "\"$env:UGS_TOOLS_CLI\"" } else { "\"$UGS_TOOLS_CLI\"" };
    let mut parts = Vec::new();

    if let Some(scope_raw) = env.get("UGS_TOOL_CATALOG_SCOPE") {
        if let Ok(scope) = serde_json::from_str::<Scope>(scope_raw) {
            if !scope.workspace_id.is_empty() && !scope.session_id.is_empty() && !scope.agent_id.is_empty() {
                parts.push(format!("【工具自动检索】\n需要找工具时，由你自行查询，无需用户打开面板或选择工具。优先使用当前 Agent 原生的工具搜索、延迟加载或工具注册表。UGS 补充目录可通过终端查询：\nnode {script} tools search \"关键词\"\nnode {script} tools inspect '<工具ID>'\nnode {script} tools list\n会话身份和数据目录已由环境变量注入，无需填写工作区、会话、账号或模型。搜索先返回摘要，inspect 再取参数 Schema。目录是缓存证据；无快照、无匹配或覆盖未知不代表没有工具。只使用当前 Agent 实际暴露的调用通道与权限，不把目录查询当作工具执行。\n\n"));
            }
        }
    }

    if env.get("UGS_BROWSER_BRIDGE_URL").is_some_and(|s| !s.is_empty())
        && env.get("UGS_BROWSER_BRIDGE_TOKEN").is_some_and(|s| !s.is_empty())
    {
        parts.push(format!("【内置实时测试浏览器】\n测试本地网页/前端服务（如 http://localhost:5189）时，可直接驱动 UGS 内置浏览器——AI 打开的浏览器和本地文件预览会自动在独立预览窗口打开，不占用主窗口的预览标签（用户同屏实时可见并可随时手动接管）。桥接地址与鉴权令牌已由环境变量注入：\nnode {script} browser open \"http://localhost:5189\"\nnode {script} browser click \"button.submit\"\nnode {script} browser fill \"input[name=q]\" \"hello\"\nnode {script} browser wait \".result\" --timeout 5000\nnode {script} browser eval \"document.title\"\nnode {script} browser screenshot --out \".ultragamestudio/temp/check.png\"\nnode {script} browser console\nnode {script} browser cdp \"Emulation.setDeviceMetricsOverride\" '{{\"width\":1280,\"height\":800,\"deviceScaleFactor\":1,\"mobile\":false}}'\nnode {script} browser state | text | reload | back | forward | close\n\n"));
    }

    if parts.is_empty() { None } else { Some(parts.concat()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guidance_requires_an_exact_injected_session_and_script() {
        let mut env = HashMap::new();
        assert!(guidance(Some(&env)).is_none());
        env.insert("UGS_TOOL_CATALOG_SCOPE".into(), r#"{"workspaceId":"w","sessionId":"s","agentId":"codex","providerId":"p","channelId":"c","model":"m"}"#.into());
        assert!(guidance(Some(&env)).is_none());
        env.insert("UGS_TOOLS_CLI".into(), "C:/UGS/cli/ugs.mjs".into());
        let text = guidance(Some(&env)).unwrap();
        assert!(text.contains("tools search"));
        assert!(text.contains("tools inspect"));
        assert!(text.contains("当前 Agent 原生"));
        assert!(text.contains("缓存证据"));
        assert!(!text.contains("--session"));
        assert!(!text.contains("browser open"));
        env.insert("UGS_BROWSER_BRIDGE_URL".into(), "http://127.0.0.1:12345".into());
        env.insert("UGS_BROWSER_BRIDGE_TOKEN".into(), "tok".into());
        let with_browser = guidance(Some(&env)).unwrap();
        assert!(with_browser.contains("browser open"));
        assert!(with_browser.contains("browser screenshot"));
        env.insert("UGS_TOOL_CATALOG_SCOPE".into(), "{}".into());
        let browser_only = guidance(Some(&env)).unwrap();
        assert!(!browser_only.contains("tools search"));
        assert!(browser_only.contains("browser open"));
        env.remove("UGS_BROWSER_BRIDGE_TOKEN");
        assert!(guidance(Some(&env)).is_none());
    }
}
