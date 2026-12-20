use anyhow::{Context, Result};
use regex::Regex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedLine {
    Empty,
    Reset {
        raw: String,
    },
    Event {
        state: String,
        description: String,
        panel_address: String,
        raw: String,
    },
    Unparsed {
        raw: String,
    },
}

#[derive(Debug, Clone)]
pub struct LineParser {
    event_regex: Regex,
    reset_keyword: String,
}

impl LineParser {
    pub fn new(event_regex: &str, reset_keyword: &str) -> Result<Self> {
        let compiled = Regex::new(event_regex)
            .with_context(|| format!("invalid parser.event_regex: {event_regex}"))?;
        Ok(Self {
            event_regex: compiled,
            reset_keyword: reset_keyword.to_ascii_uppercase(),
        })
    }

    pub fn parse(&self, raw_line: &str) -> ParsedLine {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            return ParsedLine::Empty;
        }
        if !self.reset_keyword.is_empty()
            && trimmed.to_ascii_uppercase().contains(&self.reset_keyword)
        {
            return ParsedLine::Reset {
                raw: trimmed.to_string(),
            };
        }
        if let Some(caps) = self.event_regex.captures(trimmed) {
            let state = caps
                .name("state")
                .map(|m| m.as_str().to_ascii_uppercase())
                .unwrap_or_default();
            let description = caps
                .name("desc")
                .map(|m| m.as_str().trim().to_string())
                .unwrap_or_default();
            let panel_address = caps
                .name("addr")
                .map(|m| m.as_str().to_ascii_uppercase())
                .unwrap_or_default();
            if !state.is_empty() && !panel_address.is_empty() {
                return ParsedLine::Event {
                    state,
                    description,
                    panel_address,
                    raw: trimmed.to_string(),
                };
            }
        }
        ParsedLine::Unparsed {
            raw: trimmed.to_string(),
        }
    }
}

/// Infers alert category from event description text when a device is unmapped.
pub fn infer_category(description: &str) -> &'static str {
    let upper = description.to_ascii_uppercase();
    if upper.contains("WATERFLOW")
        || upper.contains("SPRINKLER")
        || upper.contains("FM-200")
        || upper.contains("FM200")
    {
        "SUPPRESSION"
    } else {
        "FIRE"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEFAULT_REGEX: &str =
        r"^(?P<state>ALARM|TROUBL|SUPERVISORY|CLEAR)\s+(?P<desc>.+?)\s+(?P<addr>L\d{2}[DM]\d{3})\b";

    fn parser() -> LineParser {
        LineParser::new(DEFAULT_REGEX, "SYSTEM RESET").unwrap()
    }

    #[test]
    fn parses_alarm_and_waterflow() {
        let p = parser();
        assert_eq!(
            p.parse("ALARM SMOKE DETECTOR BLDG 1 LOBBY L01D001"),
            ParsedLine::Event {
                state: "ALARM".into(),
                description: "SMOKE DETECTOR BLDG 1 LOBBY".into(),
                panel_address: "L01D001".into(),
                raw: "ALARM SMOKE DETECTOR BLDG 1 LOBBY L01D001".into(),
            }
        );
        let wf = p.parse("ALARM WATERFLOW BLDG 2 FLOOR 05 SPRINKLER L07M005");
        assert!(
            matches!(wf, ParsedLine::Event { ref description, .. } if infer_category(description) == "SUPPRESSION")
        );
    }

    #[test]
    fn parses_clear_reset_and_unparsed() {
        let p = parser();
        assert!(matches!(
            p.parse("CLEAR SMOKE DETECTOR L01D001"),
            ParsedLine::Event { state, .. } if state == "CLEAR"
        ));
        assert!(matches!(
            p.parse("2026-12-20 12:00:00 SYSTEM RESET BLDG 1"),
            ParsedLine::Reset { .. }
        ));
        assert!(matches!(
            p.parse("BOOT COMPLETE N-6000 v4.2"),
            ParsedLine::Unparsed { .. }
        ));
        assert_eq!(p.parse("   \r\n "), ParsedLine::Empty);
    }
}
