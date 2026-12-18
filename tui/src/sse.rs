//! Incremental `text/event-stream` parser for `GET /api/events`, with the
//! same rules as the web UI's (`packages/web/src/live/sse.ts`): lines end in
//! LF, CRLF or CR; `data:` lines accumulate (one leading space dropped) and a
//! blank line dispatches them; `:` comments (heartbeats) and other fields are
//! ignored. Chunks may split anywhere, even mid-line or mid-character.

use crate::api::{ChangeEvent, ChangeKind};

#[derive(Debug, Default)]
pub struct SseParser {
    /// The current line's bytes so far.
    line: Vec<u8>,
    /// `data:` values of the message being built.
    data: Vec<String>,
    /// A CR ended the last byte; an LF right after it belongs to it.
    pending_cr: bool,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed one chunk; returns the data of every message it completed.
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for &b in chunk {
            if std::mem::take(&mut self.pending_cr) && b == b'\n' {
                continue;
            }
            match b {
                b'\r' => {
                    self.pending_cr = true;
                    self.end_line(&mut out);
                }
                b'\n' => self.end_line(&mut out),
                _ => self.line.push(b),
            }
        }
        out
    }

    fn end_line(&mut self, out: &mut Vec<String>) {
        let bytes = std::mem::take(&mut self.line);
        if bytes.is_empty() {
            if !self.data.is_empty() {
                out.push(std::mem::take(&mut self.data).join("\n"));
            }
            return;
        }
        let line = String::from_utf8_lossy(&bytes);
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        if field == "data" {
            self.data
                .push(value.strip_prefix(' ').unwrap_or(value).to_string());
        }
    }
}

/// One message's data as a change event; anything unparsable counts as a
/// `reset` (refetch everything), as a newer server's events might be.
pub fn parse_change(data: &str) -> ChangeEvent {
    serde_json::from_str(data).unwrap_or(ChangeEvent {
        kind: ChangeKind::Reset,
        ids: vec![],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed_all(chunks: &[&[u8]]) -> Vec<String> {
        let mut parser = SseParser::new();
        chunks.iter().flat_map(|c| parser.feed(c)).collect()
    }

    #[test]
    fn one_message_per_blank_line() {
        let out = feed_all(&[b"data: a\n\ndata: b\n\n"]);
        assert_eq!(out, vec!["a", "b"]);
    }

    #[test]
    fn chunks_split_anywhere() {
        let text = "data: {\"kind\":\"ticket\",\"ids\":[\"é-1\"]}\n\n".as_bytes();
        for at in 0..text.len() {
            let out = feed_all(&[&text[..at], &text[at..]]);
            assert_eq!(out, vec!["{\"kind\":\"ticket\",\"ids\":[\"é-1\"]}"], "{at}");
        }
    }

    #[test]
    fn crlf_and_cr_end_lines_even_split_between_chunks() {
        assert_eq!(feed_all(&[b"data: a\r\n\r\n"]), vec!["a"]);
        assert_eq!(feed_all(&[b"data: a\r\r"]), vec!["a"]);
        assert_eq!(feed_all(&[b"data: a\r", b"\n\r", b"\n"]), vec!["a"]);
    }

    #[test]
    fn heartbeats_and_other_fields_are_ignored() {
        let out = feed_all(&[b":\n\n: ping\n\nevent: x\nid: 3\ndata: a\n\n"]);
        assert_eq!(out, vec!["a"]);
    }

    #[test]
    fn multi_line_data_joins_with_newlines() {
        let out = feed_all(&[b"data: a\ndata:b\ndata\n\n"]);
        assert_eq!(out, vec!["a\nb\n"]);
    }

    #[test]
    fn incomplete_message_waits_for_its_blank_line() {
        let mut parser = SseParser::new();
        assert!(parser.feed(b"data: a\n").is_empty());
        assert_eq!(parser.feed(b"\n"), vec!["a"]);
    }

    #[test]
    fn change_events_parse_and_junk_is_a_reset() {
        let ev = parse_change(r#"{"kind":"ticket","ids":["u-1","u-0"]}"#);
        assert_eq!(ev.kind, ChangeKind::Ticket);
        assert_eq!(ev.ids, vec!["u-1", "u-0"]);
        assert_eq!(parse_change("not json").kind, ChangeKind::Reset);
        assert_eq!(parse_change(r#"{"ids":[]}"#).kind, ChangeKind::Reset);
        let newer = parse_change(r#"{"kind":"comment","ids":["x"]}"#);
        assert_eq!(newer.kind, ChangeKind::Unknown);
    }
}
