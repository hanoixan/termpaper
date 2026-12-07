#!/usr/bin/env python3
"""
Spinning 3D cube example for Termpaper.

Usage:
    python cube.py [-l <lines>]

Displays a WebGL-rendered spinning cube inline in the terminal.

Options:
    -l, --lines <count>   Number of terminal lines to occupy (default: 10)
"""

import argparse
from termpaper import Termpaper


def main():
    parser = argparse.ArgumentParser(description="Spinning 3D cube")
    parser.add_argument(
        "-l", "--lines", type=int, default=10,
        help="Number of terminal lines to occupy (default: 10)",
    )
    args = parser.parse_args()

    tp = Termpaper()

    html = """
    <style>
        * { margin: 0; padding: 0; }
        html, body { height: 100%; overflow: hidden; background: #1e1e2e; }
        canvas { width: 100%; height: 100%; display: block; }
    </style>
    <canvas id="c"></canvas>
    <script>
        var canvas = document.getElementById('c');
        var gl = canvas.getContext('webgl');

        /* ── Shaders ── */
        var vsrc = [
            'attribute vec3 aPos;',
            'attribute vec3 aCol;',
            'uniform mat4 uMVP;',
            'varying vec3 vCol;',
            'void main() {',
            '  vCol = aCol;',
            '  gl_Position = uMVP * vec4(aPos, 1.0);',
            '}'
        ].join('\\n');

        var fsrc = [
            'precision mediump float;',
            'varying vec3 vCol;',
            'void main() { gl_FragColor = vec4(vCol, 1.0); }'
        ].join('\\n');

        function compile(type, src) {
            var s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            return s;
        }
        var prog = gl.createProgram();
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsrc));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsrc));
        gl.linkProgram(prog);
        gl.useProgram(prog);

        var aPos = gl.getAttribLocation(prog, 'aPos');
        var aCol = gl.getAttribLocation(prog, 'aCol');
        var uMVP = gl.getUniformLocation(prog, 'uMVP');

        /* ── Cube geometry ──
           6 faces × 2 triangles × 3 vertices = 36 verts
           Colors from Catppuccin Mocha palette */
        var S = 0.5;
        var faces = [
            /* front  – mauve   #cba6f7 */
            { n: [ 0, 0, 1], c: [0.796, 0.651, 0.969] },
            /* back   – blue    #89b4fa */
            { n: [ 0, 0,-1], c: [0.537, 0.706, 0.980] },
            /* right  – green   #a6e3a1 */
            { n: [ 1, 0, 0], c: [0.651, 0.890, 0.631] },
            /* left   – peach   #fab387 */
            { n: [-1, 0, 0], c: [0.980, 0.702, 0.529] },
            /* top    – red     #f38ba8 */
            { n: [ 0, 1, 0], c: [0.953, 0.545, 0.659] },
            /* bottom – yellow  #f9e2af */
            { n: [ 0,-1, 0], c: [0.976, 0.886, 0.686] }
        ];

        var verts = [];
        faces.forEach(function(f) {
            /* Build a quad perpendicular to f.n */
            var n = f.n;
            var u, v;
            if (Math.abs(n[1]) === 1) {
                u = [1,0,0]; v = [0,0,n[1]];
            } else if (Math.abs(n[0]) === 1) {
                u = [0,1,0]; v = [0,0,n[0]];
            } else {
                u = [1,0,0]; v = [0,n[2],0];
            }
            var corners = [[-1,-1],[1,-1],[1,1],[-1,1]];
            var idx = [0,1,2, 0,2,3];
            idx.forEach(function(i) {
                var cu = corners[i][0], cv = corners[i][1];
                verts.push(
                    n[0]*S + u[0]*S*cu + v[0]*S*cv,
                    n[1]*S + u[1]*S*cu + v[1]*S*cv,
                    n[2]*S + u[2]*S*cu + v[2]*S*cv,
                    f.c[0], f.c[1], f.c[2]
                );
            });
        });

        var buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

        var stride = 24; /* 6 floats × 4 bytes */
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(aCol);
        gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, stride, 12);

        gl.enable(gl.DEPTH_TEST);

        /* ── Matrix helpers ── */
        function mul(a, b) {
            var o = new Float32Array(16);
            for (var i = 0; i < 4; i++)
                for (var j = 0; j < 4; j++) {
                    var s = 0;
                    for (var k = 0; k < 4; k++) s += a[i*4+k] * b[k*4+j];
                    o[i*4+j] = s;
                }
            return o;
        }
        function rotX(a) {
            var c = Math.cos(a), s = Math.sin(a);
            return new Float32Array([
                1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1
            ]);
        }
        function rotY(a) {
            var c = Math.cos(a), s = Math.sin(a);
            return new Float32Array([
                c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1
            ]);
        }
        function perspective(fov, aspect, near, far) {
            var f = 1.0 / Math.tan(fov / 2);
            var nf = 1.0 / (near - far);
            return new Float32Array([
                f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1,
                0,0,2*far*near*nf,0
            ]);
        }
        function translate(x, y, z) {
            return new Float32Array([
                1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1
            ]);
        }

        /* ── Render loop ── */
        function resize() {
            var dpr = window.devicePixelRatio || 1;
            var w = canvas.clientWidth * dpr;
            var h = canvas.clientHeight * dpr;
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
        }

        var t0 = performance.now();
        function frame() {
            resize();
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0.118, 0.118, 0.180, 1.0); /* #1e1e2e */
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

            var t = (performance.now() - t0) / 1000.0;
            var aspect = canvas.width / canvas.height;

            var proj = perspective(Math.PI / 4, aspect, 0.1, 10.0);
            var view = translate(0, 0, -2.5);
            var model = mul(rotY(t * 0.7), rotX(t * 0.5));
            var mvp = mul(mul(model, view), proj);

            gl.uniformMatrix4fv(uMVP, false, mvp);
            gl.drawArrays(gl.TRIANGLES, 0, 36);
            requestAnimationFrame(frame);
        }
        frame();
    </script>
    """

    tp.content(0, html, cb=args.lines - 1)
    tp.on("closed", lambda _: tp.stop(), item=0)  # the user closed the pane's item
    try:
        tp.run()
    finally:
        tp.close()


if __name__ == "__main__":
    main()
