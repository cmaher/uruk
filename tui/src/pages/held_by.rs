//! The "Held by" line of the ticket detail page, worded like the CLI's, except that it never shows `· no worker` (see `build`):
//! `claude@mini#350 (last seen 1m ago) · worker w3 (Explore, active 2m ago)`.

use crate::context::TuiContext;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use std::time::{SystemTime, UNIX_EPOCH};
use urukui::api::{ClaimWorker, Ticket, TicketClaim};

/// The line for a held ticket; stale or quiet parts use the warning colour.
pub fn held_by_line(ticket: &Ticket, ctx: &TuiContext) -> Option<Line<'static>> {
    let claim = ticket.claim.as_ref()?;
    Some(build(claim, now_secs(), ctx))
}

fn build(claim: &TicketClaim, now: i64, ctx: &TuiContext) -> Line<'static> {
    let key = Style::default().fg(ctx.theme.neutral_content);
    let plain = Style::default().fg(ctx.theme.base_content);
    let warn = Style::default().fg(ctx.theme.warning);
    let stale = if claim.stale { ", stale" } else { "" };
    let seen = ago(&claim.last_seen_at, now);
    let mut spans = vec![
        Span::styled("Held by: ", key),
        Span::styled(
            format!("{} (last seen {seen}{stale})", claim.name),
            if claim.stale { warn } else { plain },
        ),
    ];
    // No worker on the claim: the JSON cannot tell "none on this ticket" from
    // "the session has none", so only the holder is shown.
    if let Some(w) = &claim.worker {
        spans.push(Span::styled(" · ", key));
        spans.push(Span::styled(
            worker_text(w, now),
            if w.quiet { warn } else { plain },
        ));
    }
    Line::from(spans)
}

/// `worker w3 (Explore, active 2m ago[, quiet])`
fn worker_text(w: &ClaimWorker, now: i64) -> String {
    let kind = w
        .agent_type
        .as_deref()
        .map(|t| format!("{t}, "))
        .unwrap_or_default();
    let quiet = if w.quiet { ", quiet" } else { "" };
    format!(
        "worker {} ({kind}active {}{quiet})",
        w.name,
        ago(&w.last_seen_at, now)
    )
}

/// `Nm ago`, never negative; an unparsable timestamp reads as `?`.
fn ago(at: &str, now: i64) -> String {
    match parse_secs(at) {
        Some(t) => format!("{}m ago", ((now - t) / 60).max(0)),
        None => "? ago".to_string(),
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Unix seconds of an ISO-8601 UTC timestamp (`2026-12-24T18:13:58.713Z`).
fn parse_secs(at: &str) -> Option<i64> {
    let num = |r: std::ops::Range<usize>| at.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, s) = (num(11..13)?, num(14..16)?, num(17..19)?);
    // Days from civil (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-12-24T18:10:00.000Z";

    fn claim(stale: bool, worker: Option<ClaimWorker>) -> TicketClaim {
        TicketClaim {
            name: "claude@mini#350".into(),
            last_seen_at: "2026-12-24T18:09:00.000Z".into(),
            stale,
            worker,
        }
    }

    fn worker(quiet: bool, kind: Option<&str>) -> ClaimWorker {
        ClaimWorker {
            name: "w3".into(),
            agent_type: kind.map(Into::into),
            last_seen_at: "2026-12-24T18:08:00.000Z".into(),
            quiet,
        }
    }

    fn text(line: &Line) -> String {
        line.spans.iter().map(|s| s.content.as_ref()).collect()
    }

    fn render(c: &TicketClaim) -> Line<'static> {
        build(c, parse_secs(NOW).unwrap(), &TuiContext::default())
    }

    #[test]
    fn parses_timestamps() {
        assert_eq!(parse_secs("1970-01-02T00:00:01Z"), Some(86_401));
        assert_eq!(parse_secs("nope"), None);
    }

    #[test]
    fn held_with_worker() {
        let line = render(&claim(false, Some(worker(false, Some("Explore")))));
        assert_eq!(
            text(&line),
            "Held by: claude@mini#350 (last seen 1m ago) · worker w3 (Explore, active 2m ago)"
        );
    }

    #[test]
    fn held_without_worker_or_type() {
        assert_eq!(
            text(&render(&claim(false, None))),
            "Held by: claude@mini#350 (last seen 1m ago)"
        );
        let line = render(&claim(false, Some(worker(false, None))));
        assert!(text(&line).ends_with("worker w3 (active 2m ago)"));
    }

    #[test]
    fn stale_and_quiet_use_the_warning_colour() {
        let ctx = TuiContext::default();
        let line = render(&claim(true, Some(worker(true, None))));
        assert!(text(&line).contains("last seen 1m ago, stale)"));
        assert!(text(&line).contains("active 2m ago, quiet)"));
        let warn = Some(ctx.theme.warning);
        assert_eq!(line.spans[1].style.fg, warn);
        assert_eq!(line.spans[3].style.fg, warn);
        let calm = render(&claim(false, Some(worker(false, None))));
        assert_ne!(calm.spans[1].style.fg, warn);
        assert_ne!(calm.spans[3].style.fg, warn);
    }

    #[test]
    fn tickets_deserialize_with_or_without_claim() {
        let base = r#""id":"a-1","project":"a","repo":null,"feature":null,"parent":null,"type":"task","status":"open","priority":2,"rank":"a","title":"T","body":"","branch":null,"created_at":"x","updated_at":"x","children_total":0,"children_closed":0,"blocked":false"#;
        let none: Ticket = serde_json::from_str(&format!("{{{base}}}")).unwrap();
        assert!(none.claim.is_none());
        let null: Ticket = serde_json::from_str(&format!("{{{base},\"claim\":null}}")).unwrap();
        assert!(null.claim.is_none());
        let claim = r#""claim":{"session":350,"name":"claude@mini#350","harness":"claude","host":"mini","last_seen_at":"x","stale":false,"worker":"#;
        let w = r#"{"name":"w3","agent_type":null,"last_seen_at":"x","quiet":true}"#;
        let with: Ticket = serde_json::from_str(&format!("{{{base},{claim}{w}}}}}")).unwrap();
        assert!(with.claim.unwrap().worker.unwrap().quiet);
        let bare: Ticket = serde_json::from_str(&format!("{{{base},{claim}null}}}}")).unwrap();
        assert!(bare.claim.unwrap().worker.is_none());
    }
}
