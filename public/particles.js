/*
 * A cloud of dots in simple 3D that becomes a robot, then an approval stamp.
 * Each shape is drawn once on a hidden canvas, and every dot copies the place and colour of one of its pixels.
 */
const SIZE = 240;
const clamp = (n) => Math.min(1, Math.max(0, n));

function drawRobot(c) {
  const blue = c.createLinearGradient(40, 30, 200, 200);
  blue.addColorStop(0, '#7cc0ff');
  blue.addColorStop(0.5, '#1f66ff');
  blue.addColorStop(1, '#0032c8');
  c.fillStyle = '#ffb938';
  c.fill(new Path2D('M52 72 L62 18 L104 52 Z M188 72 L178 18 L136 52 Z'));
  c.fillStyle = '#0032c8';
  c.beginPath(); c.roundRect(18, 100, 204, 46, 18); c.fill();
  c.fillStyle = blue;
  c.beginPath(); c.roundRect(36, 48, 168, 146, 46); c.fill();
  c.fillStyle = '#0a1738';
  c.beginPath(); c.roundRect(56, 74, 128, 94, 34); c.fill();
  c.fillStyle = '#5fe3ff';
  c.beginPath(); c.roundRect(82, 96, 20, 36, 10); c.roundRect(138, 96, 20, 36, 10); c.fill();
  c.lineWidth = 7; c.lineCap = 'round'; c.strokeStyle = '#5fe3ff';
  c.stroke(new Path2D('M104 146 Q120 158 136 146'));
}

function drawStamp(c) {
  c.strokeStyle = '#ffb938'; c.lineWidth = 15;
  c.beginPath(); c.arc(120, 120, 98, 0, 7); c.stroke();
  c.strokeStyle = '#8bb6ff'; c.lineWidth = 6;
  c.beginPath(); c.arc(120, 120, 77, 0, 7); c.stroke();
  c.strokeStyle = '#0049ff'; c.lineWidth = 25; c.lineCap = c.lineJoin = 'round';
  c.stroke(new Path2D('M80 124 L108 152 L162 92'));
}

/** Pick `count` coloured points from a drawing. The middle bulges forward, so it looks round when it turns. */
function sample(draw, count) {
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const c = canvas.getContext('2d', { willReadFrequently: true });
  draw(c);
  const { data } = c.getImageData(0, 0, SIZE, SIZE);
  const filled = [];
  for (let i = 0; i < SIZE * SIZE; i++) if (data[i * 4 + 3] > 200) filled.push(i);
  return Array.from({ length: count }, () => {
    const i = filled[Math.floor(Math.random() * filled.length)];
    const [x, y] = [(i % SIZE + Math.random()) / SIZE * 2 - 1, (Math.floor(i / SIZE) + Math.random()) / SIZE * 2 - 1];
    return { x, y, z: 0.42 * Math.sqrt(Math.max(0, 1 - x * x - y * y)) - 0.2, rgb: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] };
  });
}

function cloud(count) {
  return Array.from({ length: count }, () => {
    const [turn, up, r] = [Math.random() * Math.PI * 2, Math.random() * 2 - 1, 0.9 + Math.random() * 0.9];
    const flat = Math.sqrt(1 - up * up) * r;
    return { x: Math.cos(turn) * flat * 1.5, y: up * r * 0.85, z: Math.sin(turn) * flat, rgb: Math.random() < 0.18 ? [255, 185, 56] : [110, 155, 255] };
  });
}

// Runs on the graphics card for every dot: morph between shapes, turn, add depth, then step away from the pointer.
const VERTEX = `
  attribute vec3 cloud, robot, stamp, cloudColour, robotColour, stampColour;
  attribute float delay;
  uniform vec2 size, pointer;
  uniform float toRobot, toStamp, spin, scale, dot;
  varying vec3 colour;
  float part(float whole) { return smoothstep(0.0, 1.0, (whole - delay) / 0.55); }
  void main() {
    float a = part(toRobot), b = part(toStamp);
    vec3 at = mix(mix(cloud, robot, a), stamp, b);
    at.xy *= 1.0 + sin(b * 3.1416) * 0.45;
    float near = 3.2 / (3.2 - (at.z * cos(spin) - at.x * sin(spin)));
    vec2 place = size / 2.0 + vec2(at.x * cos(spin) + at.z * sin(spin), at.y) * near * scale;
    vec2 away = place - pointer;
    place += away * pow(max(0.0, 1.0 - length(away) / 95.0), 2.0) * 0.9;
    gl_Position = vec4(place.x / size.x * 2.0 - 1.0, 1.0 - place.y / size.y * 2.0, 0.0, 1.0);
    gl_PointSize = dot * min(1.9, near * near);
    colour = mix(mix(cloudColour, robotColour, a), stampColour, b);
  }`;
const FRAGMENT = `
  precision mediump float;
  varying vec3 colour;
  void main() {
    float alpha = smoothstep(0.5, 0.38, length(gl_PointCoord - 0.5));
    gl_FragColor = vec4(colour * alpha, alpha);
  }`;

function program(gl, attributes) {
  const made = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made));
  gl.useProgram(made);
  for (const [name, values, width] of attributes) {
    const place = gl.getAttribLocation(made, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, width, gl.FLOAT, false, 0, 0);
  }
  return (name, ...values) => gl[`uniform${values.length}f`](gl.getUniformLocation(made, name), ...values);
}

/** Animate the dots on `canvas`. `progress()` returns how far the reader has scrolled through the story, from 0 to 1. */
export function assemble(canvas, progress, still) {
  const gl = canvas.getContext('webgl');
  if (!gl) return; // The story still reads well without the picture.
  const count = innerWidth < 800 ? 2200 : 5000;
  const shapes = { cloud: cloud(count), robot: sample(drawRobot, count), stamp: sample(drawStamp, count) };
  const set = program(gl, [
    ...Object.entries(shapes).flatMap(([name, dots]) => [
      [name, dots.flatMap(({ x, y, z }) => [x, y, z]), 3],
      [`${name}Colour`, dots.flatMap(({ rgb }) => rgb.map((channel) => channel / 255)), 3],
    ]),
    ['delay', Array.from({ length: count }, () => Math.random() * 0.45), 1],
  ]);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const pointer = { x: -999, y: -999, turn: 0 };
  let [shown, turn, frame] = [still ? 0.5 : progress(), 0, 0];

  function resize() {
    const ratio = Math.min(2, devicePixelRatio);
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    gl.viewport(0, 0, canvas.width, canvas.height);
    const scale = Math.min(width, height) * 0.4;
    set('size', width, height);
    set('scale', scale);
    set('dot', (scale > 180 ? 3.4 : 2.7) * ratio);
    paint(0);
  }

  function paint(now) {
    const toRobot = clamp((shown - 0.06) / 0.34);
    set('toRobot', toRobot);
    set('toStamp', clamp((shown - 0.62) / 0.26));
    set('spin', turn + (1 - toRobot) * now / 9000 + Math.sin(now / 2600) * 0.12);
    set('pointer', pointer.x, pointer.y);
    gl.drawArrays(gl.POINTS, 0, count);
  }

  function loop(now) {
    shown += (progress() - shown) * 0.12;
    turn += (pointer.turn - turn) * 0.06;
    paint(now);
    frame = requestAnimationFrame(loop);
  }

  new ResizeObserver(resize).observe(canvas);
  resize();
  if (still) return;
  addEventListener('pointermove', (event) => {
    const box = canvas.getBoundingClientRect();
    pointer.x = event.clientX - box.left;
    pointer.y = event.clientY - box.top;
    pointer.turn = (event.clientX / innerWidth - 0.5) * 1.1;
  }, { passive: true });
  // Rest while the canvas is off screen.
  new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(frame);
    if (entry.isIntersecting) frame = requestAnimationFrame(loop);
  }).observe(canvas);
}
