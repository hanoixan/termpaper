//! ConPTY's questions as a session starts, answered here, at once.
//!
//! A pseudo console made with PSEUDOCONSOLE_INHERIT_CURSOR (portable-pty's) starts by asking the
//! terminal where its cursor is (`ESC [ 6 n`) and what it is (`ESC [ c`), and waits only a short while
//! for the answers. The pane's terminal answers them once the page has parsed them, which in a window
//! still being made took 700 ms (the soak's run 5 on Windows). Answered late, the answer reaches the
//! shell as typed keys: `ESC [ 1 ; 1 R` reads as F3, PSReadLine's character search, which takes the
//! next key typed, so a new pane's first command lost its first letter ("echo" ran as "cho").
//!
//! So the answers go from the session's reader as it reads the questions, with the cursor where the
//! pane's terminal has it when its output starts (a restored pane's is not at the top), and the
//! questions are taken out of what the pane gets, so its terminal does not answer them again.
//! Only the session's leading output is looked at: up to the device-attributes question, the first
//! printable character, or `LOOK_BYTES`, whichever comes first.

/// The most of the session's first output looked at for its questions.
const LOOK_BYTES: usize = 256;

/// xterm.js's answer to the device-attributes question (what the pane's terminal would send).
const DA1_ANSWER: &[u8] = b"\x1b[?1;2c";

/// The questions at the start of one session's output, and where the cursor is.
pub struct Hello {
    row: u16,
    col: u16,
    looked: usize,
    done: bool,
    /// A sequence cut by the end of a read, kept for the next.
    held: Vec<u8>,
}

impl Hello {
    /// The cursor's row and column, from 1, in the pane's terminal as its output starts.
    pub fn new(row: u16, col: u16) -> Self {
        Hello {
            row: row.max(1),
            col: col.max(1),
            looked: 0,
            done: false,
            held: Vec::new(),
        }
    }

    /// One read: what the pane gets, and what to write to the session at once (the answers).
    pub fn read(&mut self, data: &[u8]) -> (Vec<u8>, Vec<u8>) {
        if self.done {
            return (data.to_vec(), Vec::new());
        }
        let mut input = std::mem::take(&mut self.held);
        input.extend_from_slice(data);
        let (mut pass, mut answers) = (Vec::with_capacity(input.len()), Vec::new());
        let mut i = 0;
        while i < input.len() {
            if self.done {
                pass.extend_from_slice(&input[i..]);
                break;
            }
            let b = input[i];
            if b == 0x1b {
                // A CSI sequence: ESC [ parameters, then a final byte in 0x40..=0x7e.
                let Some(len) = csi_len(&input[i..]) else {
                    if csi_unfinished(&input[i..]) && self.looked + (input.len() - i) < LOOK_BYTES {
                        // Cut by the read: the rest comes next. Not counted in `looked` yet: the
                        // whole sequence is, once read (counted here too, it was counted twice).
                        self.held = input[i..].to_vec();
                        return (pass, answers);
                    }
                    // Not a CSI sequence (an OSC, a lone ESC): passed on, and looking ends.
                    self.done = true;
                    continue;
                };
                let seq = &input[i..i + len];
                match seq {
                    b"\x1b[6n" => {
                        answers.extend_from_slice(
                            format!("\x1b[{};{}R", self.row, self.col).as_bytes(),
                        );
                    }
                    b"\x1b[c" | b"\x1b[0c" => {
                        answers.extend_from_slice(DA1_ANSWER);
                        self.done = true; // ConPTY's last question
                    }
                    _ => pass.extend_from_slice(seq),
                }
                i += len;
                self.looked += len;
            } else {
                // Text, or another control: the session is under way.
                self.done = true;
            }
            if self.looked >= LOOK_BYTES {
                self.done = true;
            }
        }
        (pass, answers)
    }
}

/// `s` is the start of a CSI sequence the read cut short: ESC, or ESC [ and its parameters so far.
fn csi_unfinished(s: &[u8]) -> bool {
    match s {
        [0x1b] => true,
        [0x1b, b'[', rest @ ..] => rest.iter().all(|b| matches!(b, 0x20..=0x3f)),
        _ => false,
    }
}

/// The length of the CSI sequence `s` starts with, if it holds a whole one.
fn csi_len(s: &[u8]) -> Option<usize> {
    if s.len() < 3 || s[0] != 0x1b || s[1] != b'[' {
        return None;
    }
    for (j, &b) in s.iter().enumerate().skip(2) {
        match b {
            0x20..=0x3f => continue,
            0x40..=0x7e => return Some(j + 1),
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conptys_questions_are_answered_and_kept_from_the_pane() {
        let mut h = Hello::new(1, 1);
        let (pass, answers) = h.read(b"\x1b[1t\x1b[6n\x1b[c\x1b[?1004h\x1b[?9001h");
        assert_eq!(pass, b"\x1b[1t\x1b[?1004h\x1b[?9001h");
        assert_eq!(answers, b"\x1b[1;1R\x1b[?1;2c");
        // Later questions are the pane's to answer.
        let (pass, answers) = h.read(b"\x1b[6n");
        assert_eq!(pass, b"\x1b[6n");
        assert!(answers.is_empty());
    }

    #[test]
    fn a_restored_panes_cursor_is_where_its_terminal_has_it() {
        let mut h = Hello::new(12, 5);
        let (_, answers) = h.read(b"\x1b[6n\x1b[c");
        assert_eq!(answers, b"\x1b[12;5R\x1b[?1;2c");
    }

    #[test]
    fn questions_split_across_reads_are_still_answered() {
        let mut h = Hello::new(1, 1);
        let (pass, answers) = h.read(b"\x1b[1t\x1b[");
        assert_eq!(pass, b"\x1b[1t");
        assert!(answers.is_empty());
        let (pass, answers) = h.read(b"6n\x1b[c\x1b[?1004h");
        assert_eq!(pass, b"\x1b[?1004h");
        assert_eq!(answers, b"\x1b[1;1R\x1b[?1;2c");
    }

    #[test]
    fn a_sequence_cut_by_a_read_counts_once_toward_the_look() {
        // 143 bytes: counted twice (held, then whole) it would pass LOOK_BYTES and end the look.
        let long = format!("\x1b[{}", "1;".repeat(70));
        let mut h = Hello::new(1, 1);
        let (pass, answers) = h.read(long.as_bytes());
        assert!(pass.is_empty() && answers.is_empty());
        let (pass, answers) = h.read(b"t\x1b[6n\x1b[c");
        assert_eq!(pass, format!("{long}t").as_bytes());
        assert_eq!(answers, b"\x1b[1;1R\x1b[?1;2c");
    }

    #[test]
    fn output_that_is_not_conptys_start_passes_untouched() {
        let mut h = Hello::new(1, 1);
        let (pass, answers) = h.read(b"hello\x1b[6n");
        assert_eq!(pass, b"hello\x1b[6n");
        assert!(answers.is_empty());
        let mut h = Hello::new(1, 1);
        let (pass, answers) = h.read(b"\x1b]0;title\x07\x1b[6n");
        assert_eq!(pass, b"\x1b]0;title\x07\x1b[6n");
        assert!(answers.is_empty());
    }
}
