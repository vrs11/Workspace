//! Bounded JSON-lines MCP stdio transport. Only this process reads the terminal's
//! capability; it never becomes a tool argument or a persisted Codex setting.
use serde_json::{Value, json};
use std::io::{BufRead, Read, Write};
pub(super) const LIMIT: u64 = 1024 * 1024;
pub(super) const INSTRUCTIONS: &str = "Control only the Workspace window that owns this terminal. Use these tools when the user asks to open, activate, close or reveal files. list_open_tabs returns tab IDs and paths; use tab_id to address a particular view. Paths are relative to the project root (not the shell's current directory), or absolute paths inside that project. Closing uses normal save handling; never assume a canceled or failed close succeeded. Tools are unavailable outside an integrated Workspace terminal.";

pub(super) fn tools() -> Value {
    let target = json!({"type":"object","properties":{
        "tab_id":{"type":"string","description":"An exact ID returned by list_open_tabs."},
        "path":{"type":"string","description":"Project-relative or absolute file path."}
    },"oneOf":[{"required":["tab_id"]},{"required":["path"]}],"additionalProperties":false});
    json!([
        {"name":"open_file","description":"Open a file in this Workspace window and make it active. Optionally navigate to a one-based line.","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":2147483647}},"required":["path"],"additionalProperties":false},"annotations":{"destructiveHint":false,"openWorldHint":false}},
        {"name":"activate_tab","description":"Make an already-open tab active without opening a new file.","inputSchema":target,"annotations":{"destructiveHint":false,"openWorldHint":false}},
        {"name":"close_tab","description":"Close an open tab using Workspace's normal save handling. A canceled close is reported as an error; unsaved changes are never silently discarded.","inputSchema":target,"annotations":{"destructiveHint":false,"openWorldHint":false}},
        {"name":"reveal_file","description":"Find and select a file or directory in Explorer, expanding its parent folders. Does not change the active editor.","inputSchema":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false},"annotations":{"destructiveHint":false,"openWorldHint":false}},
        {"name":"list_open_tabs","description":"List this window's open tabs, paths, active tab and unsaved state.","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true,"openWorldHint":false}}
    ])
}

pub(super) fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    available: bool,
    mut call: impl FnMut(&str, Value) -> Result<Value, String>,
) -> std::io::Result<()> {
    loop {
        let mut line = String::new();
        let count = input.by_ref().take(LIMIT + 1).read_line(&mut line)?;
        if count == 0 {
            return Ok(());
        }
        if count as u64 > LIMIT || !line.ends_with('\n') {
            return Err(std::io::Error::other(
                "MCP frame exceeds its limit or is incomplete",
            ));
        }
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => {
                writeln!(
                    output,
                    "{}",
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Invalid JSON"}})
                )?;
                output.flush()?;
                continue;
            }
        };
        let Some(id) = request.get("id") else {
            continue;
        };
        let method = request.get("method").and_then(Value::as_str);
        let result = if request.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || method.is_none()
        {
            Err((-32600, "Invalid request"))
        } else {
            match method.unwrap() {
                "initialize" => {
                    let version = request["params"]["protocolVersion"].as_str().unwrap_or("");
                    let version = if ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
                        .contains(&version)
                    {
                        version
                    } else {
                        "2025-03-26"
                    };
                    Ok(
                        json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"workspace-editor","version":env!("CARGO_PKG_VERSION")},"instructions":INSTRUCTIONS}),
                    )
                }
                "ping" => Ok(json!({})),
                "tools/list" => Ok(json!({"tools":if available {tools()} else {json!([])}})),
                "tools/call" => {
                    let params = &request["params"];
                    let name = params["name"].as_str().unwrap_or("");
                    let args = params.get("arguments").cloned().unwrap_or(json!({}));
                    let response = if available {
                        call(name, args)
                    } else {
                        Err("Open a new terminal inside Workspace to use editor controls.".into())
                    };
                    Ok(match response {
                        Ok(value) => {
                            json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":false})
                        }
                        Err(error) => {
                            json!({"content":[{"type":"text","text":error}],"isError":true})
                        }
                    })
                }
                _ => Err((-32601, "Method not found")),
            }
        };
        let response = match result {
            Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
            Err((code, message)) => {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
            }
        };
        writeln!(output, "{response}")?;
        output.flush()?;
    }
}

pub(super) fn forward(
    address: &str,
    token: &str,
    name: &str,
    arguments: Value,
) -> Result<Value, String> {
    use std::{
        io::BufReader,
        net::{SocketAddr, TcpStream},
        time::Duration,
    };
    let address: SocketAddr = address
        .parse()
        .map_err(|_| "Invalid Workspace connection")?;
    if !address.ip().is_loopback() {
        return Err("Workspace connections must be local".into());
    }
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(3))
        .map_err(|_| "Workspace window is no longer available")?;
    socket
        .set_read_timeout(Some(Duration::from_secs(125)))
        .map_err(|_| "Workspace connection failed")?;
    socket
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|_| "Workspace connection failed")?;
    let frame = json!({"token":token,"name":name,"arguments":arguments}).to_string();
    if frame.len() as u64 >= LIMIT {
        return Err("Workspace request is too large".into());
    }
    writeln!(socket, "{frame}").map_err(|_| "Workspace request failed")?;
    let mut response = String::new();
    BufReader::new(socket)
        .take(LIMIT + 1)
        .read_line(&mut response)
        .map_err(|_| "Workspace did not finish the action; check its window")?;
    if response.len() as u64 > LIMIT {
        return Err("Workspace response is too large".into());
    }
    let value: Value = serde_json::from_str(&response).map_err(|_| "Workspace connection ended")?;
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        Err(error.into())
    } else {
        value
            .get("result")
            .cloned()
            .ok_or_else(|| "Invalid Workspace response".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stdio_negotiates_and_returns_tools_results_errors_and_no_notification_reply() {
        let requests = [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_open_tabs"}}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"bad"}}),
            json!({"jsonrpc":"2.0","id":5,"method":"bad"}),
        ];
        let text = requests
            .iter()
            .map(|r| format!("{r}\n"))
            .collect::<String>();
        let mut output = Vec::new();
        serve(std::io::Cursor::new(text), &mut output, true, |name, _| {
            if name == "list_open_tabs" {
                Ok(json!({"tabs":[]}))
            } else {
                Err("Unknown tool".into())
            }
        })
        .unwrap();
        let responses: Vec<Value> = String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(responses.len(), 5);
        assert_eq!(responses[0]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(responses[1]["result"]["tools"].as_array().unwrap().len(), 5);
        assert_eq!(
            responses[2]["result"]["structuredContent"],
            json!({"tabs":[]})
        );
        assert_eq!(responses[3]["result"]["isError"], true);
        assert_eq!(responses[4]["error"]["code"], -32601);
    }
    #[test]
    fn outside_terminal_is_inert_and_oversized_input_is_bounded() {
        let mut output = Vec::new();
        serve(
            std::io::Cursor::new("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n"),
            &mut output,
            false,
            |_, _| panic!("No connection outside terminal"),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&output).unwrap()["result"]["tools"],
            json!([])
        );
        assert!(
            serve(
                std::io::Cursor::new(vec![b'x'; LIMIT as usize + 2]),
                Vec::new(),
                true,
                |_, _| unreachable!()
            )
            .is_err()
        );
        assert!(
            forward("192.0.2.1:1234", "token", "list_open_tabs", json!({}))
                .unwrap_err()
                .contains("local")
        );
    }
}
