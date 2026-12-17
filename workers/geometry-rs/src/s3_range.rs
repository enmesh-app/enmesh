use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use chrono::Utc;
use hmac::{Hmac, KeyInit, Mac};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, HOST, RANGE};
use reqwest::Client;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

const EMPTY_PAYLOAD_SHA256: &str =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[async_trait]
pub trait RangeReader: Send + Sync {
    async fn content_length(&self) -> Result<u64>;
    async fn read_range(&self, start: u64, end_inclusive: u64) -> Result<Vec<u8>>;
}

#[derive(Debug, Clone)]
pub struct S3SourceConfig {
    pub bucket: String,
    pub prefix: String,
    pub endpoint: Option<String>,
    pub region: String,
    pub access_key_id: Option<String>,
    pub secret_access_key: Option<String>,
    pub force_path_style: bool,
}

#[derive(Debug, Clone)]
pub struct S3ListedObject {
    pub relative_path: String,
    pub size_bytes: i64,
}

impl S3SourceConfig {
    pub fn from_config_json(config_json: &serde_json::Value) -> Result<Self> {
        let bucket = config_json
            .get("s3Bucket")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| std::env::var("S3_BUCKET").ok().filter(|s| !s.is_empty()))
            .ok_or_else(|| anyhow!("S3 storage source is missing s3Bucket"))?;

        let prefix = config_json
            .get("s3Prefix")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim_matches('/')
            .to_string();

        let endpoint = config_json
            .get("s3Endpoint")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.trim_end_matches('/').to_string())
            .or_else(|| {
                std::env::var("S3_ENDPOINT")
                    .ok()
                    .filter(|s| !s.is_empty())
                    .map(|s| s.trim_end_matches('/').to_string())
            });

        let region = config_json
            .get("s3Region")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| std::env::var("S3_REGION").ok().filter(|s| !s.is_empty()))
            .unwrap_or_else(|| "us-east-1".to_string());

        let access_key_id = std::env::var("S3_ACCESS_KEY_ID")
            .ok()
            .filter(|s| !s.is_empty());
        let secret_access_key = std::env::var("S3_SECRET_ACCESS_KEY")
            .ok()
            .filter(|s| !s.is_empty());
        let force_path_style = std::env::var("S3_FORCE_PATH_STYLE")
            .ok()
            .map(|v| v != "false" && v != "0")
            .unwrap_or(true);

        Ok(Self {
            bucket,
            prefix,
            endpoint,
            region,
            access_key_id,
            secret_access_key,
            force_path_style,
        })
    }

    pub fn full_key(&self, relative_path: &str) -> String {
        let cleaned = relative_path.trim_start_matches('/');
        if self.prefix.is_empty() {
            cleaned.to_string()
        } else {
            format!("{}/{}", self.prefix, cleaned)
        }
    }

    fn base_host_and_path(&self, key: Option<&str>) -> Result<(String, String, String)> {
        let encoded_key = key.map(encode_s3_path).unwrap_or_default();
        if let Some(ep) = &self.endpoint {
            let parsed = reqwest::Url::parse(ep).context("invalid S3 endpoint URL")?;
            let host = match parsed.port() {
                Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("")),
                None => parsed.host_str().unwrap_or("").to_string(),
            };
            let scheme = parsed.scheme();
            let canonical_uri = if self.force_path_style {
                if encoded_key.is_empty() {
                    format!("/{}", encode_uri_component(&self.bucket))
                } else {
                    format!("/{}/{}", encode_uri_component(&self.bucket), encoded_key)
                }
            } else if encoded_key.is_empty() {
                "/".to_string()
            } else {
                format!("/{encoded_key}")
            };
            let full_host = if self.force_path_style {
                host
            } else {
                format!("{}.{}", self.bucket, host)
            };
            let url = format!("{scheme}://{full_host}{canonical_uri}");
            Ok((url, full_host, canonical_uri))
        } else {
            let host = format!("{}.s3.{}.amazonaws.com", self.bucket, self.region);
            let canonical_uri = if encoded_key.is_empty() {
                "/".to_string()
            } else {
                format!("/{encoded_key}")
            };
            let url = format!("https://{host}{canonical_uri}");
            Ok((url, host, canonical_uri))
        }
    }

    fn build_signed_headers(
        &self,
        method: &str,
        host: &str,
        canonical_uri: &str,
        canonical_query: &str,
        extra_range: Option<&str>,
    ) -> Result<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(HOST, HeaderValue::from_str(host)?);
        if let Some(range) = extra_range {
            headers.insert(RANGE, HeaderValue::from_str(range)?);
        }

        let (Some(access_key), Some(secret_key)) = (&self.access_key_id, &self.secret_access_key)
        else {
            return Ok(headers);
        };

        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();

        headers.insert("x-amz-date", HeaderValue::from_str(&amz_date)?);
        headers.insert(
            "x-amz-content-sha256",
            HeaderValue::from_static(EMPTY_PAYLOAD_SHA256),
        );

        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{EMPTY_PAYLOAD_SHA256}\nx-amz-date:{amz_date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";

        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{EMPTY_PAYLOAD_SHA256}"
        );
        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex::encode(Sha256::digest(canonical_request.as_bytes()))
        );

        let k_date = hmac_sha256(format!("AWS4{secret_key}").as_bytes(), date_stamp.as_bytes())?;
        let k_region = hmac_sha256(&k_date, self.region.as_bytes())?;
        let k_service = hmac_sha256(&k_region, b"s3")?;
        let k_signing = hmac_sha256(&k_service, b"aws4_request")?;
        let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes())?);

        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
        );
        headers.insert(AUTHORIZATION, HeaderValue::from_str(&auth)?);
        Ok(headers)
    }

    pub async fn list_objects(&self) -> Result<Vec<S3ListedObject>> {
        let client = Client::builder().build()?;
        let mut results = Vec::new();
        let mut continuation: Option<String> = None;

        loop {
            let (base_url, host, canonical_uri) = self.base_host_and_path(None)?;
            let mut params: Vec<(&str, String)> = vec![("list-type", "2".to_string())];
            if !self.prefix.is_empty() {
                params.push(("prefix", format!("{}/", self.prefix)));
            }
            if let Some(tok) = &continuation {
                params.push(("continuation-token", tok.clone()));
            }
            params.sort_by(|a, b| a.0.cmp(b.0));

            let canonical_query = params
                .iter()
                .map(|(k, v)| format!("{}={}", encode_uri_component(k), encode_uri_component(v)))
                .collect::<Vec<_>>()
                .join("&");

            let url = format!("{base_url}?{canonical_query}");
            let headers =
                self.build_signed_headers("GET", &host, &canonical_uri, &canonical_query, None)?;
            let resp = client.get(&url).headers(headers).send().await?;
            if !resp.status().is_success() {
                bail!("S3 ListObjectsV2 failed with HTTP {}", resp.status());
            }
            let xml = resp.text().await?;
            let (batch, next_token) = parse_list_objects_xml(&xml, &self.prefix)?;
            results.extend(batch);
            continuation = next_token;
            if continuation.is_none() {
                break;
            }
        }

        Ok(results)
    }
}

pub struct S3RangeReader {
    client: Client,
    cfg: S3SourceConfig,
    relative_path: String,
}

impl S3RangeReader {
    pub fn new(cfg: S3SourceConfig, relative_path: impl Into<String>) -> Result<Self> {
        Ok(Self {
            client: Client::builder().build()?,
            cfg,
            relative_path: relative_path.into(),
        })
    }
}

#[async_trait]
impl RangeReader for S3RangeReader {
    async fn content_length(&self) -> Result<u64> {
        let key = self.cfg.full_key(&self.relative_path);
        let (url, host, canonical_uri) = self.cfg.base_host_and_path(Some(&key))?;
        let headers = self
            .cfg
            .build_signed_headers("HEAD", &host, &canonical_uri, "", None)?;
        let resp = self.client.head(&url).headers(headers).send().await?;
        if !resp.status().is_success() {
            bail!("S3 HEAD failed with HTTP {}", resp.status());
        }
        let len = resp
            .headers()
            .get(reqwest::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or_else(|| anyhow!("S3 HEAD response missing Content-Length"))?;
        Ok(len)
    }

    async fn read_range(&self, start: u64, end_inclusive: u64) -> Result<Vec<u8>> {
        const MAX_RANGE_READ_BYTES: u64 = 132 * 1024 * 1024;
        if end_inclusive < start {
            return Ok(Vec::new());
        }
        let requested_len = end_inclusive
            .saturating_sub(start)
            .saturating_add(1);
        if requested_len > MAX_RANGE_READ_BYTES {
            bail!(
                "S3 Range GET request exceeds maximum allowed size ({requested_len} > {MAX_RANGE_READ_BYTES})"
            );
        }

        let key = self.cfg.full_key(&self.relative_path);
        let (url, host, canonical_uri) = self.cfg.base_host_and_path(Some(&key))?;
        let range_header = format!("bytes={start}-{end_inclusive}");
        let headers = self.cfg.build_signed_headers(
            "GET",
            &host,
            &canonical_uri,
            "",
            Some(&range_header),
        )?;
        let mut resp = self.client.get(&url).headers(headers).send().await?;
        if !(resp.status().is_success() || resp.status().as_u16() == 206) {
            bail!("S3 Range GET failed with HTTP {}", resp.status());
        }
        let max_bytes = requested_len.min(MAX_RANGE_READ_BYTES) as usize;
        if let Some(cl) = resp.content_length() {
            if cl > max_bytes as u64 {
                bail!("S3 Range GET response Content-Length ({cl}) exceeds requested limit ({max_bytes})");
            }
        }
        let mut out = Vec::with_capacity(max_bytes.min(1024 * 1024));
        while let Some(chunk) = resp.chunk().await? {
            if out.len().saturating_add(chunk.len()) > max_bytes {
                bail!("S3 Range GET response body exceeded requested limit ({max_bytes} bytes)");
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Result<Vec<u8>> {
    let mut mac =
        HmacSha256::new_from_slice(key).map_err(|_| anyhow!("invalid HMAC key length"))?;
    mac.update(data);
    Ok(mac.finalize().into_bytes().to_vec())
}

fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn encode_s3_path(key: &str) -> String {
    key.split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn parse_list_objects_xml(xml: &str, prefix: &str) -> Result<(Vec<S3ListedObject>, Option<String>)> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut objects = Vec::new();
    let mut in_contents = false;
    let mut cur_key = String::new();
    let mut cur_size: i64 = 0;
    let mut next_token: Option<String> = None;
    let mut text = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                if e.name().as_ref() == "Contents" {
                    in_contents = true;
                    cur_key.clear();
                    cur_size = 0;
                }
                text.clear();
            }
            Ok(Event::Text(t)) => {
                text.push_str(t.as_ref());
            }
            Ok(Event::GeneralRef(reference)) => {
                let encoded = format!("&{};", reference.as_ref());
                let decoded = quick_xml::escape::unescape(&encoded)
                    .map_err(|err| anyhow!("invalid S3 XML reference: {err}"))?;
                text.push_str(&decoded);
            }
            Ok(Event::End(e)) => {
                let tag = e.name();
                let name = tag.as_ref();
                if in_contents {
                    if name == "Key" {
                        cur_key = std::mem::take(&mut text);
                    } else if name == "Size" {
                        cur_size = text.trim().parse().unwrap_or(0);
                    }
                } else if name == "NextContinuationToken" && !text.is_empty() {
                    next_token = Some(std::mem::take(&mut text));
                }
                if name == "Contents" {
                    in_contents = false;
                    if !cur_key.is_empty() && !cur_key.ends_with('/') {
                        let rel = if !prefix.is_empty()
                            && cur_key.starts_with(&format!("{prefix}/"))
                        {
                            cur_key[prefix.len() + 1..].to_string()
                        } else {
                            cur_key.clone()
                        };
                        objects.push(S3ListedObject {
                            relative_path: rel,
                            size_bytes: cur_size,
                        });
                    }
                }
                text.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => return Err(anyhow!("failed parsing S3 ListObjectsV2 XML: {err}")),
            _ => {}
        }
    }

    Ok((objects, next_token))
}

#[cfg(test)]
mod xml_upgrade_tests {
    use super::parse_list_objects_xml;

    #[test]
    fn escaped_s3_keys_and_tokens_keep_their_text() {
        let xml = concat!(
            "<ListBucketResult><Contents><Key>models/A &amp; B&#46;stl</Key><Size> 12 </Size>",
            "</Contents><NextContinuationToken>next&amp;page</NextContinuationToken>",
            "</ListBucketResult>"
        );
        let (objects, next) = parse_list_objects_xml(xml, "models").unwrap();
        assert_eq!(objects.len(), 1);
        assert_eq!(objects[0].relative_path, "A & B.stl");
        assert_eq!(objects[0].size_bytes, 12);
        assert_eq!(next.as_deref(), Some("next&page"));
    }
}
