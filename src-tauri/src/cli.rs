//! Uses the Claude Code and Codex command-line tools the user has already signed in to.
//! OpenEditShorts runs them unmodified and never reads or stores their credentials.
//! Each request runs in an empty folder with the tools' own file and shell access off.
use crate::{ai::Request, media::last_lines};
use serde_json::Value;
use std::{path::{Path, PathBuf}, process::Stdio};
use tokio::{io::AsyncWriteExt, process::Command};

/// Apps opened from Finder get a minimal PATH, so look where these tools install themselves.
fn search_path() -> std::ffi::OsString {
    let home = PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default());
    let mut dirs = vec![home.join(".local/bin"), home.join(".claude/local"), home.join(".npm-global/bin")];
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    dirs.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));
    std::env::join_paths(dirs).unwrap_or_default()
}

fn command(name: &str) -> Result<Command, String> {
    let path = search_path();
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let found = std::env::split_paths(&path).map(|d| d.join(&file)).find(|p| p.is_file());
    let mut cmd = Command::new(found.ok_or(format!("{} is not installed on this computer.", title(name)))?);
    cmd.env("PATH", path).stdin(Stdio::null()).kill_on_drop(true);
    // Use the signed-in account, not a key that happens to be in the environment.
    for key in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "CLAUDECODE"] {
        cmd.env_remove(key);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    Ok(cmd)
}

fn title(name: &str) -> &str {
    if name == "claude" { "Claude Code" } else { "Codex" }
}

/// Ok when signed in. Otherwise says what to do.
pub async fn status(name: &str) -> Result<(), String> {
    let mut cmd = command(name)?;
    let sign_in = if name == "claude" {
        cmd.args(["auth", "status"]);
        "claude auth login"
    } else {
        cmd.args(["login", "status"]);
        "codex login"
    };
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    let signed_in = out.status.success()
        && (name != "claude"
            || serde_json::from_slice::<Value>(&out.stdout).is_ok_and(|v| v["loggedIn"] == true));
    if signed_in {
        Ok(())
    } else {
        Err(format!("{} is not signed in. Open Terminal and run: {sign_in}", title(name)))
    }
}

async fn feed(mut cmd: Command, input: &str) -> Result<std::process::Output, String> {
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().unwrap();
    let input = input.to_owned();
    // Write while reading, so neither side can block the other.
    tokio::spawn(async move {
        let _ = stdin.write_all(input.as_bytes()).await;
    });
    tokio::time::timeout(std::time::Duration::from_secs(300), child.wait_with_output())
        .await
        .map_err(|_| "The AI took longer than 5 minutes. Try a smaller request.".to_string())?
        .map_err(|e| e.to_string())
}

pub async fn claude(req: &Request) -> Result<String, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = command("claude")?;
    cmd.current_dir(dir.path()).args(["-p", "--output-format", "json", "--tools", "", "--safe-mode"]);
    cmd.args(["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]);
    cmd.args(["--json-schema", &req.schema.to_string(), "--system-prompt", &req.system]);
    if !req.model.trim().is_empty() {
        cmd.args(["--model", req.model.trim()]);
    }
    let out = feed(cmd, &req.prompt).await?;
    let reply: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    if reply["structured_output"].is_object() && reply["is_error"] != true {
        return Ok(reply["structured_output"].to_string());
    }
    status("claude").await?;
    let detail = reply["result"].as_str().map_or_else(|| last_lines(&out.stderr), String::from);
    Err(format!("Claude Code could not finish. {detail}"))
}

pub async fn codex(req: &Request) -> Result<String, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let (schema, answer) = (dir.path().join("schema.json"), dir.path().join("answer.json"));
    std::fs::write(&schema, req.schema.to_string()).map_err(|e| e.to_string())?;
    let mut cmd = command("codex")?;
    cmd.args(["exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"]);
    cmd.args(["--sandbox", "read-only", "--color", "never"]);
    for feature in unneeded_features().await? {
        cmd.args(["--disable", &feature]);
    }
    if !req.model.trim().is_empty() {
        cmd.args(["--model", req.model.trim()]);
    }
    cmd.arg("--output-schema").arg(&schema).arg("-o").arg(&answer);
    cmd.arg("-C").arg(dir.path()).arg("-");
    let out = feed(cmd, &format!("{}\n\n{}", req.system, req.prompt)).await?;
    if let Some(text) = read_answer(&answer).filter(|_| out.status.success()) {
        return Ok(text);
    }
    status("codex").await?;
    Err(format!("Codex could not finish. {}", last_lines(&out.stderr)))
}

fn read_answer(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok().filter(|t| !t.trim().is_empty())
}

/// Codex rejects unknown feature names, so only turn off ones this version has.
async fn unneeded_features() -> Result<Vec<String>, String> {
    const UNNEEDED: [&str; 10] = [
        "shell_tool", "unified_exec", "apps", "browser_use", "browser_use_external", "computer_use",
        "in_app_browser", "image_generation", "plugins", "hooks",
    ];
    let out = command("codex")?.args(["features", "list"]).output().await.map_err(|e| e.to_string())?;
    let list = String::from_utf8_lossy(&out.stdout);
    Ok(list
        .lines()
        .filter(|l| l.trim_end().ends_with("true") && !l.contains("removed"))
        .filter_map(|l| l.split_whitespace().next())
        .filter(|name| UNNEEDED.contains(name))
        .map(String::from)
        .collect())
}
