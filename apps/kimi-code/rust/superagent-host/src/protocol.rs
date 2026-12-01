use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub auth: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct Response {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

impl Response {
    pub fn ok(id: u64, data: Value) -> Self {
        Self {
            id,
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn error(id: u64, code: &str, message: &str) -> Self {
        Self {
            id,
            ok: false,
            data: None,
            error: Some(ErrorBody {
                code: code.to_string(),
                message: message.to_string(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_request_without_params() {
        let request: Request = serde_json::from_str(r#"{"id":7,"method":"lease.acquire"}"#).unwrap();
        assert_eq!(request.id, 7);
        assert_eq!(request.method, "lease.acquire");
        assert!(request.params.is_null());
        assert!(request.auth.is_none());
    }

    #[test]
    fn serializes_ok_and_error_shapes() {
        let ok = serde_json::to_value(Response::ok(1, serde_json::json!({"lease_id": "lease-1"}))).unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["data"]["lease_id"], "lease-1");
        assert!(ok.get("error").is_none());

        let err = serde_json::to_value(Response::error(2, "unknown_method", "nope")).unwrap();
        assert_eq!(err["ok"], false);
        assert_eq!(err["error"]["code"], "unknown_method");
        assert!(err.get("data").is_none());
    }
}
