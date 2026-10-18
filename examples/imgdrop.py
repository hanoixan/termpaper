#!/usr/bin/env python3
"""
Drag-and-drop media viewer: drop an image or video onto the iframe to display it.

Usage:
    python imgdrop.py
"""

from termpaper import Termpaper

tp = Termpaper()

html = """
<style>
    html, body {
        margin: 0; padding: 0; height: 100%;
        background: #1e1e2e; overflow: hidden;
        display: flex; justify-content: center; align-items: center;
    }
    #prompt {
        color: #6c7086; font: 18px monospace;
        pointer-events: none;
    }
    img, video {
        max-width: 100%; max-height: 100%;
        object-fit: contain; border-radius: 4px;
    }
    #filename {
        position: absolute; top: 8px; left: 12px;
        color: #a6adc8; font: 12px monospace;
        background: rgba(0,0,0,0.5); padding: 2px 8px;
        border-radius: 4px; display: none;
    }
    #overlay {
        position: fixed; inset: 0;
        background: rgba(137,180,250,0.12);
        border: 2px dashed #89b4fa;
        display: none; justify-content: center; align-items: center;
        pointer-events: none; z-index: 10;
    }
    #overlay span { color: #89b4fa; font: 16px monospace; }
</style>
<div id="overlay"><span>Drop file</span></div>
<div id="prompt">Drop an image or video here</div>
<div id="filename"></div>
<script>
    var prompt = document.getElementById('prompt');
    var fname = document.getElementById('filename');
    var overlay = document.getElementById('overlay');
    var current = null;

    var dragCount = 0;
    document.addEventListener('dragenter', function(e) {
        dragCount++;
        overlay.style.display = 'flex';
    });
    document.addEventListener('dragleave', function(e) {
        dragCount--;
        if (dragCount <= 0) { dragCount = 0; overlay.style.display = 'none'; }
    });
    document.addEventListener('drop', function() {
        dragCount = 0; overlay.style.display = 'none';
    });

    termpaper.on('show', function(data) {
        if (current) current.remove();
        prompt.style.display = 'none';

        var src = 'data:' + data.type + ';base64,' + data.data;

        if (data.type.indexOf('video') === 0) {
            var el = document.createElement('video');
            el.src = src;
            el.controls = true;
            el.autoplay = true;
            el.loop = true;
            el.muted = true;
        } else {
            var el = document.createElement('img');
            el.src = src;
        }

        document.body.appendChild(el);
        current = el;
        fname.textContent = data.name;
        fname.style.display = 'block';
    });
</script>
"""

tp.content(0, html, rows=20)


@tp.on("drop")
def on_drop(data):
    mime = data["type"]
    if mime.startswith("image/") or mime.startswith("video/"):
        tp.send(0, "show", data)


@tp.on("closed", item=0)
def on_close(data):
    tp.stop()


tp.run()
