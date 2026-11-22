// The background-page check: a worker of a page with network access off (vectors.html) tries the network.
const trap = new URLSearchParams(location.search).get('trap') || '48124';
const T = `127.0.0.1:${trap}`;
fetch(`http://${T}/v-worker`, { mode: 'no-cors' }).catch(() => {});
try { new WebSocket(`ws://${T}/v-worker-ws`); } catch (e) { /* refused */ }
try { importScripts(`http://${T}/v-worker-import.js`); } catch (e) { /* refused */ }
