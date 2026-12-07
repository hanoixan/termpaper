#!/usr/bin/env python3
"""
Pac-Man example for Termpaper.

Usage:
    python pacman.py [-l <lines>]

Displays a classic Pac-Man game inline in the terminal.
Use WASD keys to move. Eat all dots to win, avoid the ghosts!

Options:
    -l, --lines <count>   Number of terminal lines to occupy (default: 20)
"""

import argparse
from termpaper import Termpaper


def main():
    parser = argparse.ArgumentParser(description="Pac-Man")
    parser.add_argument(
        "-l", "--lines", type=int, default=20,
        help="Number of terminal lines to occupy (default: 20)",
    )
    args = parser.parse_args()

    tp = Termpaper()

    html = """
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body {
            height: 100%;
            overflow: hidden;
            background: #000;
            font-family: 'Segoe UI', system-ui, sans-serif;
        }
        .container {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            height: 100vh;
            gap: min(0.5vh, 4px);
        }
        .hud {
            display: flex;
            justify-content: space-between;
            width: 100%;
            max-width: 90vh;
            padding: 0 min(1vh, 8px);
            color: #fff;
            font-size: clamp(8px, 1.6vh, 14px);
            font-weight: bold;
        }
        .hud .score { color: #f9e2af; }
        .hud .lives { color: #f38ba8; }
        .hud .level { color: #89b4fa; }
        canvas {
            display: block;
            image-rendering: pixelated;
        }
        .overlay {
            position: absolute;
            top: 0; left: 0; right: 0; bottom: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            background: rgba(0,0,0,0.7);
            color: #f9e2af;
            font-size: clamp(12px, 3vh, 24px);
            font-weight: bold;
            gap: min(1vh, 8px);
            z-index: 10;
        }
        .overlay.hidden { display: none; }
        .overlay .sub {
            font-size: clamp(8px, 1.6vh, 12px);
            color: #cdd6f4;
            font-weight: normal;
        }
    </style>

    <div class="container">
        <div class="hud">
            <span class="score">SCORE: <span id="score">0</span></span>
            <span class="level">LEVEL <span id="level">1</span></span>
            <span class="lives">LIVES: <span id="lives">3</span></span>
        </div>
        <canvas id="c"></canvas>
    </div>
    <div class="overlay hidden" id="overlay">
        <div id="overlayTitle">READY!</div>
        <div class="sub" id="overlaySub">Press WASD to start</div>
    </div>

    <script>
    (function() {
        var canvas = document.getElementById('c');
        var ctx = canvas.getContext('2d');

        /* ── Maze definition ──
           0=empty, 1=wall, 2=dot, 3=power pellet, 4=ghost house door */
        var COLS = 21;
        var ROWS = 21;
        var mazeTemplate = [
            [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
            [1,2,2,2,2,2,2,2,2,2,1,2,2,2,2,2,2,2,2,2,1],
            [1,3,1,1,2,1,1,1,2,1,1,1,2,1,1,1,2,1,1,3,1],
            [1,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,1],
            [1,2,1,1,2,1,2,1,1,1,1,1,1,1,2,1,2,1,1,2,1],
            [1,2,2,2,2,1,2,2,2,2,1,2,2,2,2,1,2,2,2,2,1],
            [1,1,1,1,2,1,1,1,0,1,1,1,0,1,1,1,2,1,1,1,1],
            [0,0,0,1,2,1,0,0,0,0,0,0,0,0,0,1,2,1,0,0,0],
            [1,1,1,1,2,1,0,1,1,4,4,4,1,1,0,1,2,1,1,1,1],
            [0,0,0,0,2,0,0,1,0,0,0,0,0,1,0,0,2,0,0,0,0],
            [1,1,1,1,2,1,0,1,0,0,0,0,0,1,0,1,2,1,1,1,1],
            [0,0,0,1,2,1,0,1,1,1,1,1,1,1,0,1,2,1,0,0,0],
            [1,1,1,1,2,1,0,0,0,0,0,0,0,0,0,1,2,1,1,1,1],
            [1,2,2,2,2,2,2,2,2,2,1,2,2,2,2,2,2,2,2,2,1],
            [1,2,1,1,2,1,1,1,2,1,1,1,2,1,1,1,2,1,1,2,1],
            [1,3,2,1,2,2,2,2,2,2,0,2,2,2,2,2,2,1,2,3,1],
            [1,1,2,1,2,1,2,1,1,1,1,1,1,1,2,1,2,1,2,1,1],
            [1,2,2,2,2,1,2,2,2,2,1,2,2,2,2,1,2,2,2,2,1],
            [1,2,1,1,1,1,1,1,2,1,1,1,2,1,1,1,1,1,1,2,1],
            [1,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,1],
            [1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1]
        ];

        var maze = [];
        var totalDots = 0;
        var dotsEaten = 0;
        var score = 0;
        var lives = 3;
        var level = 1;
        var gameState = 'ready'; /* ready, playing, dying, gameover, win */
        var stateTimer = 0;
        var powerTimer = 0;
        /* ── Speed tuning (original arcade @ 60 fps) ──
           Level 1: Pac-Man 80% ≈ 8 tiles/s → move every ~7 frames
                    Ghosts  75% ≈ 7.5 t/s  → move every ~8 frames
                    Fright   50% ≈ 5 t/s   → move every ~12 frames
                    Eaten         fast      → move every ~2 frames
           Power pellet lasts ~6 s = 360 frames at level 1          */
        var PAC_SPEED = 7;       /* frames between pac-man moves */
        var GHOST_SPEED = 8;     /* frames between normal ghost moves */
        var GHOST_FRIGHT_SPEED = 12;
        var GHOST_EATEN_SPEED = 2;
        var POWER_DURATION = 360;

        var TILE = 10; /* will be recalculated on resize */

        /* ── Entities ── */
        var pacman = { x: 10, y: 15, dx: 0, dy: 0, nextDx: 0, nextDy: 0, frame: 0 };
        var ghosts = [];

        var GHOST_COLORS = ['#f38ba8', '#89b4fa', '#fab387', '#a6e3a1'];
        var GHOST_NAMES = ['blinky', 'inky', 'pinky', 'clyde'];

        function resetMaze() {
            maze = [];
            totalDots = 0;
            dotsEaten = 0;
            for (var r = 0; r < ROWS; r++) {
                maze[r] = [];
                for (var c = 0; c < COLS; c++) {
                    maze[r][c] = mazeTemplate[r][c];
                    if (maze[r][c] === 2 || maze[r][c] === 3) totalDots++;
                }
            }
        }

        function resetEntities() {
            pacman.x = 10; pacman.y = 15;
            pacman.dx = 0; pacman.dy = 0;
            pacman.nextDx = 0; pacman.nextDy = 0;
            pacman.frame = 0;

            ghosts = [];
            var ghostStarts = [
                { x: 9, y: 9 },
                { x: 10, y: 9 },
                { x: 11, y: 9 },
                { x: 10, y: 10 }
            ];
            for (var i = 0; i < 4; i++) {
                ghosts.push({
                    x: ghostStarts[i].x,
                    y: ghostStarts[i].y,
                    dx: 0, dy: -1,
                    color: GHOST_COLORS[i],
                    name: GHOST_NAMES[i],
                    scared: false,
                    eaten: false,
                    moveTimer: 0,
                    exitTimer: i * 60
                });
            }
            powerTimer = 0;
        }

        function initGame() {
            resetMaze();
            resetEntities();
            score = 0;
            lives = 3;
            level = 1;
            gameState = 'ready';
            stateTimer = 0;
            updateHUD();
            showOverlay('READY!', 'Press WASD to start');
        }

        function updateHUD() {
            document.getElementById('score').textContent = score;
            document.getElementById('lives').textContent = lives;
            document.getElementById('level').textContent = level;
        }

        function showOverlay(title, sub) {
            var ol = document.getElementById('overlay');
            ol.classList.remove('hidden');
            document.getElementById('overlayTitle').textContent = title;
            document.getElementById('overlaySub').textContent = sub || '';
        }

        function hideOverlay() {
            document.getElementById('overlay').classList.add('hidden');
        }

        /* ── Movement helpers ── */
        function isWalkable(cx, cy) {
            /* wrap horizontally */
            if (cx < 0 || cx >= COLS) return true;
            if (cy < 0 || cy >= ROWS) return false;
            var t = maze[cy][cx];
            return t !== 1;
        }

        function isWalkableGhost(cx, cy, ghost) {
            if (cx < 0 || cx >= COLS) return true;
            if (cy < 0 || cy >= ROWS) return false;
            var t = maze[cy][cx];
            if (t === 4) return true; /* ghosts can pass through door */
            return t !== 1;
        }

        function wrapX(x) {
            if (x < 0) return COLS - 1;
            if (x >= COLS) return 0;
            return x;
        }

        /* ── Ghost AI ── */
        function getGhostTarget(ghost, idx) {
            if (ghost.scared) {
                /* flee: pick random direction */
                return { x: Math.floor(Math.random() * COLS), y: Math.floor(Math.random() * ROWS) };
            }
            if (ghost.eaten) {
                return { x: 10, y: 9 }; /* return to ghost house */
            }
            switch (idx) {
                case 0: /* Blinky - chase pacman directly */
                    return { x: pacman.x, y: pacman.y };
                case 1: /* Inky - aim 2 tiles ahead of pacman */
                    return { x: pacman.x + pacman.dx * 2, y: pacman.y + pacman.dy * 2 };
                case 2: /* Pinky - aim 4 tiles ahead */
                    return { x: pacman.x + pacman.dx * 4, y: pacman.y + pacman.dy * 4 };
                case 3: /* Clyde - chase if far, scatter if close */
                    var dist = Math.abs(ghost.x - pacman.x) + Math.abs(ghost.y - pacman.y);
                    if (dist > 8) return { x: pacman.x, y: pacman.y };
                    return { x: 0, y: ROWS - 1 };
                default:
                    return { x: pacman.x, y: pacman.y };
            }
        }

        function moveGhost(ghost, idx) {
            if (ghost.exitTimer > 0) {
                ghost.exitTimer--;
                return;
            }

            /* Speed: move every N frames (arcade-matched) */
            var speed = ghost.scared ? GHOST_FRIGHT_SPEED
                      : ghost.eaten  ? GHOST_EATEN_SPEED
                      :                GHOST_SPEED;
            ghost.moveTimer++;
            if (ghost.moveTimer < speed) return;
            ghost.moveTimer = 0;

            var target = getGhostTarget(ghost, idx);
            var dirs = [
                { dx: 0, dy: -1 },
                { dx: 0, dy: 1 },
                { dx: -1, dy: 0 },
                { dx: 1, dy: 0 }
            ];

            /* Don't reverse direction */
            var bestDir = null;
            var bestDist = Infinity;

            for (var i = 0; i < dirs.length; i++) {
                var d = dirs[i];
                /* no reversing */
                if (d.dx === -ghost.dx && d.dy === -ghost.dy) continue;

                var nx = wrapX(ghost.x + d.dx);
                var ny = ghost.y + d.dy;

                if (!isWalkableGhost(nx, ny, ghost)) continue;

                var dist = Math.pow(nx - target.x, 2) + Math.pow(ny - target.y, 2);
                if (ghost.scared) {
                    /* When scared, pick randomly among valid directions */
                    dist = Math.random();
                }
                if (dist < bestDist) {
                    bestDist = dist;
                    bestDir = d;
                }
            }

            if (bestDir) {
                ghost.dx = bestDir.dx;
                ghost.dy = bestDir.dy;
                ghost.x = wrapX(ghost.x + bestDir.dx);
                ghost.y = ghost.y + bestDir.dy;
            }

            /* If eaten ghost reached home, revive */
            if (ghost.eaten && ghost.x === 10 && ghost.y === 9) {
                ghost.eaten = false;
                ghost.scared = false;
            }
        }

        /* ── Game update ── */
        var moveAccum = 0;

        function update() {
            if (gameState !== 'playing') return;

            /* Power pellet timer */
            if (powerTimer > 0) {
                powerTimer--;
                if (powerTimer === 0) {
                    for (var i = 0; i < ghosts.length; i++) {
                        if (!ghosts[i].eaten) ghosts[i].scared = false;
                    }
                }
            }

            /* Move pac-man */
            moveAccum++;
            if (moveAccum >= PAC_SPEED) {
                moveAccum = 0;

                /* Try queued direction first */
                var nx = wrapX(pacman.x + pacman.nextDx);
                var ny = pacman.y + pacman.nextDy;
                if ((pacman.nextDx !== 0 || pacman.nextDy !== 0) && isWalkable(nx, ny)) {
                    pacman.dx = pacman.nextDx;
                    pacman.dy = pacman.nextDy;
                }

                /* Move in current direction */
                nx = wrapX(pacman.x + pacman.dx);
                ny = pacman.y + pacman.dy;
                if (isWalkable(nx, ny)) {
                    pacman.x = nx;
                    pacman.y = ny;
                }

                pacman.frame = (pacman.frame + 1) % 8;

                /* Eat dots */
                if (pacman.y >= 0 && pacman.y < ROWS && pacman.x >= 0 && pacman.x < COLS) {
                    var tile = maze[pacman.y][pacman.x];
                    if (tile === 2) {
                        maze[pacman.y][pacman.x] = 0;
                        score += 10;
                        dotsEaten++;
                    } else if (tile === 3) {
                        maze[pacman.y][pacman.x] = 0;
                        score += 50;
                        dotsEaten++;
                        powerTimer = POWER_DURATION;
                        for (var i = 0; i < ghosts.length; i++) {
                            if (!ghosts[i].eaten) ghosts[i].scared = true;
                        }
                    }
                }

                updateHUD();
            }

            /* Move ghosts */
            for (var i = 0; i < ghosts.length; i++) {
                moveGhost(ghosts[i], i);
            }

            /* Check collisions */
            for (var i = 0; i < ghosts.length; i++) {
                var g = ghosts[i];
                if (g.x === pacman.x && g.y === pacman.y) {
                    if (g.scared && !g.eaten) {
                        g.eaten = true;
                        g.scared = false;
                        score += 200;
                        updateHUD();
                    } else if (!g.eaten) {
                        /* Pac-Man dies */
                        lives--;
                        updateHUD();
                        if (lives <= 0) {
                            gameState = 'gameover';
                            showOverlay('GAME OVER', 'Score: ' + score + '  |  Press WASD to restart');
                            termpaper.send('gameover', { score: score, level: level });
                        } else {
                            gameState = 'dying';
                            stateTimer = 60;
                        }
                        return;
                    }
                }
            }

            /* Check win */
            if (dotsEaten >= totalDots) {
                level++;
                gameState = 'ready';
                stateTimer = 90;
                resetMaze();
                resetEntities();
                updateHUD();
                showOverlay('LEVEL ' + level, 'Get ready...');
                setTimeout(function() {
                    if (gameState === 'ready') {
                        hideOverlay();
                        gameState = 'playing';
                    }
                }, 1500);
            }
        }

        /* ── Rendering ── */
        function resize() {
            var dpr = window.devicePixelRatio || 1;
            var maxW = window.innerWidth;
            var maxH = window.innerHeight - 24; /* leave room for HUD */
            TILE = Math.floor(Math.min(maxW / COLS, maxH / ROWS));
            if (TILE < 4) TILE = 4;
            canvas.width = COLS * TILE * dpr;
            canvas.height = ROWS * TILE * dpr;
            canvas.style.width = (COLS * TILE) + 'px';
            canvas.style.height = (ROWS * TILE) + 'px';
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        function drawMaze() {
            for (var r = 0; r < ROWS; r++) {
                for (var c = 0; c < COLS; c++) {
                    var t = maze[r][c];
                    var x = c * TILE;
                    var y = r * TILE;

                    if (t === 1) {
                        ctx.fillStyle = '#1e3a5f';
                        ctx.fillRect(x, y, TILE, TILE);
                        /* Draw wall borders */
                        ctx.strokeStyle = '#3b82f6';
                        ctx.lineWidth = 1;
                        /* Only draw border edges adjacent to non-wall */
                        if (r > 0 && maze[r-1][c] !== 1) { ctx.beginPath(); ctx.moveTo(x, y+0.5); ctx.lineTo(x+TILE, y+0.5); ctx.stroke(); }
                        if (r < ROWS-1 && maze[r+1][c] !== 1) { ctx.beginPath(); ctx.moveTo(x, y+TILE-0.5); ctx.lineTo(x+TILE, y+TILE-0.5); ctx.stroke(); }
                        if (c > 0 && maze[r][c-1] !== 1) { ctx.beginPath(); ctx.moveTo(x+0.5, y); ctx.lineTo(x+0.5, y+TILE); ctx.stroke(); }
                        if (c < COLS-1 && maze[r][c+1] !== 1) { ctx.beginPath(); ctx.moveTo(x+TILE-0.5, y); ctx.lineTo(x+TILE-0.5, y+TILE); ctx.stroke(); }
                    } else if (t === 4) {
                        /* Ghost house door */
                        ctx.fillStyle = '#fab387';
                        ctx.fillRect(x, y + TILE * 0.4, TILE, TILE * 0.2);
                    }

                    if (t === 2) {
                        /* Dot */
                        ctx.fillStyle = '#f9e2af';
                        ctx.beginPath();
                        ctx.arc(x + TILE/2, y + TILE/2, TILE * 0.12, 0, Math.PI * 2);
                        ctx.fill();
                    } else if (t === 3) {
                        /* Power pellet - pulsing */
                        var pulse = 0.7 + 0.3 * Math.sin(Date.now() / 200);
                        ctx.fillStyle = '#f9e2af';
                        ctx.beginPath();
                        ctx.arc(x + TILE/2, y + TILE/2, TILE * 0.3 * pulse, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }
            }
        }

        function drawPacman() {
            var x = pacman.x * TILE + TILE / 2;
            var y = pacman.y * TILE + TILE / 2;
            var r = TILE * 0.45;

            /* Mouth animation */
            var mouthAngle = Math.abs(Math.sin(pacman.frame * Math.PI / 4)) * 0.8;
            var startAngle = mouthAngle / 2;
            var endAngle = Math.PI * 2 - mouthAngle / 2;

            /* Rotation based on direction */
            var rot = 0;
            if (pacman.dx === 1) rot = 0;
            else if (pacman.dx === -1) rot = Math.PI;
            else if (pacman.dy === -1) rot = -Math.PI / 2;
            else if (pacman.dy === 1) rot = Math.PI / 2;

            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rot);

            ctx.fillStyle = '#f9e2af';
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, r, startAngle, endAngle);
            ctx.closePath();
            ctx.fill();

            /* Eye */
            ctx.fillStyle = '#1e1e2e';
            ctx.beginPath();
            ctx.arc(r * 0.15, -r * 0.45, r * 0.15, 0, Math.PI * 2);
            ctx.fill();

            ctx.restore();
        }

        function drawGhost(ghost) {
            var x = ghost.x * TILE + TILE / 2;
            var y = ghost.y * TILE + TILE / 2;
            var r = TILE * 0.45;

            var color = ghost.eaten ? 'rgba(100,100,200,0.3)' :
                        ghost.scared ? (powerTimer < 60 && Math.floor(Date.now()/150) % 2 ? '#fff' : '#3b82f6') :
                        ghost.color;

            ctx.fillStyle = color;

            /* Ghost body - rounded top, wavy bottom */
            ctx.beginPath();
            ctx.arc(x, y - r * 0.1, r, Math.PI, 0, false);
            /* Wavy bottom */
            var bottom = y + r * 0.9;
            var wavePhase = Date.now() / 200;
            ctx.lineTo(x + r, bottom);
            var segments = 3;
            var segW = (r * 2) / segments;
            for (var i = segments; i > 0; i--) {
                var sx = x + r - (segments - i) * segW;
                var waveY = bottom - r * 0.25 * Math.sin(wavePhase + i);
                ctx.quadraticCurveTo(sx - segW * 0.5, waveY, sx - segW, bottom);
            }
            ctx.closePath();
            ctx.fill();

            if (!ghost.eaten) {
                /* Eyes */
                var eyeR = r * 0.2;
                var eyeY = y - r * 0.15;

                ctx.fillStyle = '#fff';
                ctx.beginPath();
                ctx.arc(x - r * 0.3, eyeY, eyeR, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.arc(x + r * 0.3, eyeY, eyeR, 0, Math.PI * 2);
                ctx.fill();

                /* Pupils - look toward pacman */
                var pdx = pacman.x - ghost.x;
                var pdy = pacman.y - ghost.y;
                var pd = Math.sqrt(pdx*pdx + pdy*pdy) || 1;
                var pupilOff = eyeR * 0.4;
                var px = pdx / pd * pupilOff;
                var py = pdy / pd * pupilOff;

                ctx.fillStyle = ghost.scared ? '#fff' : '#1e1e2e';
                if (ghost.scared) ctx.fillStyle = '#f38ba8';
                ctx.beginPath();
                ctx.arc(x - r * 0.3 + px, eyeY + py, eyeR * 0.55, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.arc(x + r * 0.3 + px, eyeY + py, eyeR * 0.55, 0, Math.PI * 2);
                ctx.fill();
            } else {
                /* Just eyes for eaten ghost */
                var eyeR = r * 0.2;
                var eyeY = y - r * 0.15;
                ctx.fillStyle = '#fff';
                ctx.beginPath();
                ctx.arc(x - r * 0.3, eyeY, eyeR, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.arc(x + r * 0.3, eyeY, eyeR, 0, Math.PI * 2);
                ctx.fill();

                ctx.fillStyle = '#3b82f6';
                ctx.beginPath();
                ctx.arc(x - r * 0.3, eyeY, eyeR * 0.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.arc(x + r * 0.3, eyeY, eyeR * 0.5, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        function drawLives() {
            /* Lives are shown in the HUD via HTML */
        }

        function render() {
            resize();

            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, COLS * TILE, ROWS * TILE);

            drawMaze();

            if (gameState !== 'gameover') {
                drawPacman();
            }

            for (var i = 0; i < ghosts.length; i++) {
                drawGhost(ghosts[i]);
            }
        }

        /* ── Dying animation ── */
        function updateDying() {
            stateTimer--;
            if (stateTimer <= 0) {
                resetEntities();
                gameState = 'playing';
                hideOverlay();
            }
        }

        /* ── Main loop ── */
        function gameLoop() {
            if (gameState === 'playing') {
                update();
            } else if (gameState === 'dying') {
                updateDying();
            }
            render();
            requestAnimationFrame(gameLoop);
        }

        /* ── Input ── */
        var DIRS = { w: 'w', a: 'a', s: 's', d: 'd', arrowup: 'w', arrowleft: 'a', arrowdown: 's', arrowright: 'd' };

        /* First focus (RFC 7.4): the game's keys come without a click, and are claimed; the rest (Ctrl+C
           among them) go to the program as typed. */
        termpaper.onKey(function(e) {
            var k = e.ctrl || e.alt || e.meta ? null : DIRS[e.key.toLowerCase()];
            if (!k) return false;
            steer(k);
            return true;
        });

        function steer(k) {
            if (gameState === 'ready' || gameState === 'gameover') {
                if (k === 'w' || k === 'a' || k === 's' || k === 'd') {
                    if (gameState === 'gameover') {
                        initGame();
                    }
                    hideOverlay();
                    gameState = 'playing';
                }
            }

            if (k === 'w') { pacman.nextDx = 0; pacman.nextDy = -1; }
            else if (k === 's') { pacman.nextDx = 0; pacman.nextDy = 1; }
            else if (k === 'a') { pacman.nextDx = -1; pacman.nextDy = 0; }
            else if (k === 'd') { pacman.nextDx = 1; pacman.nextDy = 0; }
        }

        /* ── Start ── */
        initGame();
        gameLoop();
    })();
    </script>
    """

    tp.content(0, html, cb=args.lines - 1)

    @tp.on("gameover")
    def on_gameover(data):
        print(f"  Game Over! Score: {data['score']} | Level: {data['level']}")

    @tp.on("closed")
    def on_close(data):
        tp.stop()

    tp.run()


if __name__ == "__main__":
    main()
