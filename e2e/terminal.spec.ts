/**
 * E2E test scenarios for Termpaper.
 *
 * These tests require:
 * 1. A built Tauri binary (`npx tauri build`)
 * 2. `tauri-driver` installed and on PATH
 * 3. WebDriverIO or similar WebDriver client
 *
 * They will naturally be skipped if the prerequisites are not met.
 */

// E2E tests are defined here as scenarios but require the Tauri binary to run.
// When the binary exists, these can be executed with a WebDriver-based test runner.

export const scenarios = [
  {
    name: 'Terminal launches and accepts input',
    steps: [
      'Launch the application',
      'Wait for terminal to be visible',
      'Type "echo hello" and press Enter',
      'Verify "hello" appears in terminal output',
    ],
  },
  {
    name: 'OSC set creates visible iframe',
    steps: [
      'Launch the application',
      'Run a script that emits OSC set with HTML content',
      'Verify an iframe element appears in the DOM',
      'Verify frozen terminal text appears above the iframe',
    ],
  },
  {
    name: 'OSC close removes iframe',
    steps: [
      'Create an iframe via OSC set',
      'Send OSC close',
      'Verify the iframe is removed from the DOM',
      'Verify terminal continues to work below',
    ],
  },
  {
    name: 'iframe event communication',
    steps: [
      'Create an iframe with a button',
      'Click the button in the iframe',
      'Verify OSC input event is received by the PTY process',
    ],
  },
  {
    name: 'Terminal resize propagates to PTY',
    steps: [
      'Resize the window',
      'Run `stty size` or equivalent',
      'Verify rows/cols match the new window size',
    ],
  },
  {
    name: 'Process exit shows message',
    steps: [
      'Type "exit 3" in the terminal',
      'Verify "[Process exited with code 3]" message appears and the pane stays',
      'In another pane, type "exit": verify the pane closes',
    ],
  },
];
