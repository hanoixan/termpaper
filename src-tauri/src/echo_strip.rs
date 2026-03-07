/// ConPTY echo stripper for SOH-framed 1338 protocol messages.
///
/// When we write SOH-framed messages to PTY stdin, ConPTY echoes them back
/// on stdout. This stripper removes those echoes so they don't appear in
/// the terminal output.
///
/// Handles two echo forms:
/// - Raw SOH: `\x01 1338; ... \x07`
/// - Caret notation: `^A 1338; ... ^G`

const SOH: u8 = 0x01;
const BEL: u8 = 0x07;
const CARET: u8 = 0x5E; // '^'
const UPPER_A: u8 = 0x41; // 'A'
const UPPER_G: u8 = 0x47; // 'G'

const HEADER: &[u8] = b"1338;";

#[derive(Debug, Clone, Copy, PartialEq)]
enum State {
    Normal,
    SawSoh,
    InSohMessage,
    SawCaret,
    SawCaretA,
    InCaretMessage,
    InCaretSawCaret,
}

pub struct EchoStripper {
    state: State,
    header_idx: usize,
    pending: Vec<u8>,
}

impl EchoStripper {
    pub fn new() -> Self {
        Self {
            state: State::Normal,
            header_idx: 0,
            pending: Vec::new(),
        }
    }

    /// Process input bytes, returning only non-echo data.
    pub fn process(&mut self, input: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len());

        for &byte in input {
            match self.state {
                State::Normal => {
                    if byte == SOH {
                        self.state = State::SawSoh;
                        self.header_idx = 0;
                        self.pending.clear();
                        self.pending.push(byte);
                    } else if byte == CARET {
                        self.state = State::SawCaret;
                        self.pending.clear();
                        self.pending.push(byte);
                    } else {
                        out.push(byte);
                    }
                }

                State::SawSoh => {
                    if self.header_idx < HEADER.len() && byte == HEADER[self.header_idx] {
                        self.header_idx += 1;
                        self.pending.push(byte);
                        if self.header_idx == HEADER.len() {
                            // Matched SOH + "1338;" — consume until BEL
                            self.state = State::InSohMessage;
                            self.pending.clear();
                        }
                    } else {
                        // Mismatch — flush pending as data
                        out.extend_from_slice(&self.pending);
                        out.push(byte);
                        self.pending.clear();
                        self.state = State::Normal;
                    }
                }

                State::InSohMessage => {
                    if byte == BEL {
                        self.state = State::Normal;
                    }
                    // All bytes consumed silently
                }

                State::SawCaret => {
                    if byte == UPPER_A {
                        self.state = State::SawCaretA;
                        self.header_idx = 0;
                        self.pending.push(byte);
                    } else {
                        // Not ^A — flush
                        out.extend_from_slice(&self.pending);
                        out.push(byte);
                        self.pending.clear();
                        self.state = State::Normal;
                    }
                }

                State::SawCaretA => {
                    if self.header_idx < HEADER.len() && byte == HEADER[self.header_idx] {
                        self.header_idx += 1;
                        self.pending.push(byte);
                        if self.header_idx == HEADER.len() {
                            // Matched ^A + "1338;" — consume until ^G
                            self.state = State::InCaretMessage;
                            self.pending.clear();
                        }
                    } else {
                        // Mismatch — flush pending as data
                        out.extend_from_slice(&self.pending);
                        out.push(byte);
                        self.pending.clear();
                        self.state = State::Normal;
                    }
                }

                State::InCaretMessage => {
                    if byte == CARET {
                        self.state = State::InCaretSawCaret;
                    }
                    // All bytes consumed silently
                }

                State::InCaretSawCaret => {
                    if byte == UPPER_G {
                        // ^G = end of caret frame
                        self.state = State::Normal;
                    } else if byte == CARET {
                        // Another caret, stay
                    } else {
                        self.state = State::InCaretMessage;
                    }
                }
            }
        }

        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_raw_soh_frame() {
        let mut s = EchoStripper::new();
        let input = b"hello\x011338;c;h=5:AAAA\x07world";
        let out = s.process(input);
        assert_eq!(out, b"helloworld");
    }

    #[test]
    fn strips_caret_frame() {
        let mut s = EchoStripper::new();
        let input = b"hello^A1338;c;h=5:AAAA^Gworld";
        let out = s.process(input);
        assert_eq!(out, b"helloworld");
    }

    #[test]
    fn passes_through_non_matching_soh() {
        let mut s = EchoStripper::new();
        let input = b"\x01other stuff";
        let out = s.process(input);
        assert_eq!(out, b"\x01other stuff");
    }

    #[test]
    fn passes_through_non_matching_caret() {
        let mut s = EchoStripper::new();
        let input = b"^Bfoo";
        let out = s.process(input);
        assert_eq!(out, b"^Bfoo");
    }

    #[test]
    fn handles_split_across_reads() {
        let mut s = EchoStripper::new();
        let out1 = s.process(b"hello\x0113");
        let out2 = s.process(b"38;c;h=5:AAAA\x07world");
        let mut combined = out1;
        combined.extend_from_slice(&out2);
        assert_eq!(combined, b"helloworld");
    }

    #[test]
    fn normal_data_passes_through() {
        let mut s = EchoStripper::new();
        let input = b"just normal terminal data\x1b[32mgreen\x1b[0m";
        let out = s.process(input);
        assert_eq!(out, input.to_vec());
    }
}
