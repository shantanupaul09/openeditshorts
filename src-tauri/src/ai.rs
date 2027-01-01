//! AI providers. Keys live in the system keychain and never reach the web view.
use anthropic::types::beta::messages::{
    BetaEffortLevel, BetaFallbacksParam, BetaJsonOutputFormat, BetaMessageParam, BetaOutputConfig,
    BetaStopReason, MessageCreateParams,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

const SERVICE: &str = "com.openeditshorts.app";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub provider: String,
    pub model: String,
    pub base_url: String,
    pub system: String,
    pub prompt: String,
    pub schema: Value,
}

fn entry(provider: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, provider).map_err(|e| format!("Keychain is unavailable: {e}"))
}

pub fn read_key(provider: &str) -> Result<Option<String>, String> {
    match entry(provider)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Could not read the key from the keychain: {e}")),
    }
}

pub fn write_key(provider: &str, key: &str) -> Result<(), String> {
    let entry = entry(provider)?;
    let result = if key.is_empty() { entry.delete_credential() } else { entry.set_password(key) };
    match result {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Could not update the keychain: {e}")),
    }
}

/// Returns the model's JSON reply as text. The caller validates it.
pub async fn complete(req: Request, key: Option<String>) -> Result<String, String> {
    match req.provider.as_str() {
        "claudeCode" => return crate::cli::claude(&req).await,
        "codex" => return crate::cli::codex(&req).await,
        _ => {}
    }
    if req.model.trim().is_empty() {
        return Err("Choose a model in AI settings.".into());
    }
    let need = || key.clone().ok_or("Add an API key for this provider in AI settings.".to_string());
    match req.provider.as_str() {
        "claude" => {
            let client = anthropic::Client::new(need()?).map_err(|e| format!("Claude: {e}"))?;
            claude(client, &req).await
        }
        "openai" => openai("https://api.openai.com/v1", &need()?, &req).await,
        "gemini" => {
            let base = "https://generativelanguage.googleapis.com/v1beta/openai";
            compatible(base, Some(need()?), &req).await
        }
        "compatible" => compatible(req.base_url.trim_end_matches('/'), key, &req).await,
        other => Err(format!("Unknown AI provider: {other}")),
    }
}

async fn claude(client: anthropic::Client, req: &Request) -> Result<String, String> {
    let params = MessageCreateParams::new(
        req.model.as_str(),
        [BetaMessageParam::user(req.prompt.as_str())],
        16000,
    )
    .system(req.system.as_str())
    .output_config(
        BetaOutputConfig::new()
            .effort(BetaEffortLevel::Medium)
            .format(BetaJsonOutputFormat::new(req.schema.clone())),
    )
    // If a safety check declines by mistake, Anthropic retries on another Claude model.
    .add_beta("server-side-fallback-2026-07-01")
    .fallbacks(BetaFallbacksParam::Default);
    let message = client.beta().messages().create(params).await.map_err(|e| format!("Claude: {e}"))?;
    match message.stop_reason {
        Some(BetaStopReason::EndTurn) => Ok(message.text()),
        Some(BetaStopReason::Refusal) => Err("Claude declined this request.".into()),
        Some(BetaStopReason::MaxTokens) => Err("The reply was too long. Ask for a smaller change.".into()),
        other => Err(format!("Claude stopped early ({other:?}). Try again.")),
    }
}

async fn post(url: String, key: Option<&str>, body: Value) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.post(&url).json(&body);
    if let Some(key) = key {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|e| {
        if e.is_connect() { format!("Could not connect to {url}.") } else { e.to_string() }
    })?;
    let status = response.status();
    let text = response.text().await.map_err(|e| e.to_string())?;
    let json: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        // Gemini wraps its error object in an array.
        let error = if json.is_array() { &json[0]["error"] } else { &json["error"] };
        let detail = error["message"].as_str().or(error.as_str()).unwrap_or("No details given.");
        return Err(format!("The AI service returned {status}. {detail}"));
    }
    Ok(json)
}

/// ChatGPT models, through the Responses API.
async fn openai(base: &str, key: &str, req: &Request) -> Result<String, String> {
    let body = json!({
        "model": req.model,
        "instructions": req.system,
        "input": req.prompt,
        "store": false,
        "max_output_tokens": 16000,
        "text": { "format": {
            "type": "json_schema", "name": "timeline_edit", "strict": true, "schema": req.schema
        }}
    });
    let reply = post(format!("{base}/responses"), Some(key), body).await?;
    if reply["status"] == "incomplete" {
        return Err("The reply was cut short. Ask for a smaller change.".into());
    }
    let parts = reply["output"].as_array().into_iter().flatten();
    for part in parts.flat_map(|item| item["content"].as_array().into_iter().flatten()) {
        if part["type"] == "refusal" {
            return Err("ChatGPT declined this request.".into());
        }
        if let Some(text) = part["text"].as_str().filter(|_| part["type"] == "output_text") {
            return Ok(text.into());
        }
    }
    Err("ChatGPT sent an empty reply. Try again.".into())
}

/// Gemini, Ollama, LM Studio, OpenRouter and others that follow Chat Completions.
async fn compatible(base: &str, key: Option<String>, req: &Request) -> Result<String, String> {
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("Enter the server address in AI settings, for example http://localhost:11434/v1".into());
    }
    let body = json!({
        "model": req.model,
        "messages": [
            { "role": "system", "content": req.system },
            { "role": "user", "content": req.prompt }
        ],
        "response_format": { "type": "json_schema", "json_schema": {
            "name": "timeline_edit", "strict": true, "schema": req.schema
        }}
    });
    let reply = post(format!("{base}/chat/completions"), key.as_deref(), body).await?;
    let choice = &reply["choices"][0];
    if choice["finish_reason"] == "length" {
        return Err("The reply was cut short. Ask for a smaller change.".into());
    }
    choice["message"]["content"]
        .as_str()
        .filter(|t| !t.is_empty())
        .map(String::from)
        .ok_or("The model sent an empty reply. Try again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::TcpListener};

    fn request() -> Request {
        Request {
            provider: "compatible".into(),
            model: "test-model".into(),
            base_url: String::new(),
            system: "sys".into(),
            prompt: "trim it".into(),
            schema: json!({"type": "object"}),
        }
    }

    /// Serves one canned reply and hands back the raw request.
    async fn server(status: &str, reply: Value) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let reply = reply.to_string();
        let head = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", reply.len());
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut seen = String::new();
            let mut buf = [0; 4096];
            loop {
                let n = socket.read(&mut buf).await.unwrap();
                seen += &String::from_utf8_lossy(&buf[..n]);
                if let Some((head, body)) = seen.split_once("\r\n\r\n") {
                    let len: usize = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.parse().unwrap())).unwrap();
                    if body.len() >= len { break; }
                }
            }
            socket.write_all((head + &reply).as_bytes()).await.unwrap();
            seen
        });
        (base, task)
    }

    #[tokio::test]
    async fn openai_reads_text_after_reasoning() {
        let (base, seen) = server("200 OK", json!({"status": "completed", "output": [
            {"type": "reasoning", "summary": []},
            {"type": "message", "content": [{"type": "output_text", "text": "{\"ok\":1}"}]}
        ]})).await;
        assert_eq!(openai(&base, "sk-test", &request()).await.unwrap(), "{\"ok\":1}");
        let seen = seen.await.unwrap();
        assert!(seen.starts_with("POST /responses") && seen.contains("Bearer sk-test"));
        assert!(seen.contains("\"json_schema\"") && seen.contains("\"store\":false"));
    }

    #[tokio::test]
    async fn compatible_works_and_reports_errors() {
        let (base, seen) = server("200 OK", json!({"choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]})).await;
        assert_eq!(compatible(&base, None, &request()).await.unwrap(), "{}");
        assert!(!seen.await.unwrap().to_lowercase().contains("authorization"));
        let (base, _) = server("400 Bad Request", json!([{"error": {"message": "bad key"}}])).await;
        assert!(compatible(&base, None, &request()).await.unwrap_err().contains("bad key"));
    }

    #[tokio::test]
    async fn claude_returns_text() {
        let api = anthropic::transport::mock::MockHttpClient::new();
        api.push_json(200, json!({"id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-6",
            "content": [{"type": "text", "text": "{\"ok\":1}"}], "stop_reason": "end_turn", "stop_sequence": null,
            "usage": {"input_tokens": 1, "output_tokens": 1}}).to_string());
        assert_eq!(claude(api.client(), &request()).await.unwrap(), "{\"ok\":1}");
    }
}
