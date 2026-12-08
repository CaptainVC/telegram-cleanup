const TAU = Math.PI * 2;

export function scanScope(canvas) {
  const context = canvas.getContext("2d");
  if (!context) return () => {};
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const holder = canvas.parentElement;
  const marks = Array.from({ length: 38 }, (_, index) => ({
    angle: index * TAU * .61803,
    radius: .18 + Math.sqrt((index * .43217) % 1) * .75,
    size: index % 11 === 0 ? 3.1 : 1.3,
  }));

  let step = "idle";
  let width = 0;
  let height = 0;
  let ratio = 1;
  let frame;
  let visible = false;
  let pointer = [0, 0];
  let tilt = [0, 0];
  let sweep = 1.28;
  let previousTime;
  let speed = .00048;

  function resize() {
    const size = holder.getBoundingClientRect();
    width = size.width;
    height = size.height;
    ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    redraw();
  }

  function ellipse(x, y, radiusX, radiusY, rotation) {
    context.beginPath();
    context.ellipse(x, y, radiusX, radiusY, rotation, 0, TAU);
  }

  function layer(cx, cy, radius, opacity) {
    context.strokeStyle = "rgba(178, 213, 166, " + opacity + ")";
    context.setLineDash([2, 5]);
    ellipse(cx, cy, radius, radius * .74, -.22);
    context.stroke();
    context.setLineDash([]);
  }

  function draw(time) {
    if (!width || !height) return;
    const moving = !motion.matches;
    tilt = tilt.map((value, i) => moving ? value + (pointer[i] - value) * .08 : 0);
    const scanning = step === "scanning";
    const complete = step === "complete";
    const originX = width / 2 + tilt[0] * 7;
    const originY = height / 2 - 1 + tilt[1] * 6;
    const radius = Math.min(width * .385, height * .36);
    const elapsed = Math.min(40, Math.max(0, time - (previousTime ?? time)));
    previousTime = time;
    const targetSpeed = scanning ? .005 : .00048;
    speed += (targetSpeed - speed) * Math.min(1, elapsed / 170);
    if (moving) sweep = (sweep + elapsed * speed) % TAU;
    const angle = moving ? sweep : 1.28;

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineWidth = 1;

    // The rear planes move a little farther with the pointer than the main field.
    layer(originX - 9 - tilt[0] * 8, originY - radius * .23, radius * 1.03, .21);
    layer(originX + 9 + tilt[0] * 8, originY + radius * .23, radius * 1.03, .29);
    context.strokeStyle = "#cce9bc35";
    context.beginPath();
    context.moveTo(originX, originY - radius);
    context.lineTo(originX, originY + radius);
    context.moveTo(originX - radius * 1.23, originY);
    context.lineTo(originX + radius * 1.23, originY);
    context.stroke();

    context.save();
    context.translate(originX, originY);
    context.rotate(-.22);
    context.scale(1, .74);

    for (const scale of [.26, .51, .75, 1]) {
      context.strokeStyle = scale === 1 ? "#cfeec49c" : "#c2dfa956";
      context.lineWidth = scale === 1 ? 1.25 : 1;
      context.beginPath();
      context.arc(0, 0, radius * scale, 0, TAU);
      context.stroke();
    }

    for (let tick = 0; tick < 64; tick++) {
      const a = tick * TAU / 64;
      const length = tick % 8 === 0 ? 7 : 3;
      context.strokeStyle = tick % 8 === 0 ? "#d0e9bda6" : "#b5d4aa69";
      context.beginPath();
      context.moveTo(Math.cos(a) * (radius + 7), Math.sin(a) * (radius + 7));
      context.lineTo(Math.cos(a) * (radius + 7 + length), Math.sin(a) * (radius + 7 + length));
      context.stroke();
    }

    if (!complete) {
      const strength = scanning ? .31 : .10;
      for (let index = 0; index < 18; index++) {
        const back = (index + 1) * .036;
        context.beginPath();
        context.moveTo(0, 0);
        context.arc(0, 0, radius, angle - back, angle - back + .037);
        context.closePath();
        context.fillStyle = "rgba(210, 245, 158, " + strength * (1 - index / 18) + ")";
        context.fill();
      }
      context.strokeStyle = scanning ? "#e1f6b8cf" : "#cae7ad72";
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      context.stroke();
    }

    for (const [index, mark] of marks.entries()) {
      const x = Math.cos(mark.angle) * radius * mark.radius;
      const y = Math.sin(mark.angle) * radius * mark.radius;
      const passed = (angle - mark.angle + TAU * 1000) % TAU;
      const hot = (scanning && passed < .7) || (complete && index % 5 === 0);
      context.beginPath();
      context.arc(x, y, mark.size + (hot ? 1 : 0), 0, TAU);
      context.fillStyle = hot ? "#e4faaf" : index % 6 === 0 ? "#d0e8aece" : "#abc7ac86";
      context.fill();
      if (hot) {
        context.beginPath();
        context.arc(x, y, mark.size + 4, 0, TAU);
        context.strokeStyle = "#d4efa38c";
        context.stroke();
      }
    }
    context.restore();

    // A paper plane in the middle anchors the smaller moving details.
    const scale = Math.max(.8, radius / 142);
    context.save();
    context.translate(originX, originY);
    context.scale(scale, scale);
    context.beginPath();
    context.arc(0, 0, 20, 0, TAU);
    context.fillStyle = complete ? "#d1ec9c" : "#223e3c";
    context.fill();
    context.lineWidth = 1;
    context.strokeStyle = "#d6eec2ad";
    context.stroke();
    context.strokeStyle = complete ? "#284338" : "#e1f6c9";
    context.lineWidth = 1.55;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    if (complete) {
      context.moveTo(-7, 0);
      context.lineTo(-2, 5);
      context.lineTo(8, -6);
    } else {
      context.moveTo(-8, -1);
      context.lineTo(9, -8);
      context.lineTo(4, 8);
      context.lineTo(-1, 3);
      context.lineTo(6, -5);
      context.moveTo(-1, 3);
      context.lineTo(-8, -1);
    }
    context.stroke();
    context.restore();
  }

  function loop(time) {
    frame = undefined;
    draw(time);
    if (shouldAnimate()) frame = requestAnimationFrame(loop);
  }

  function shouldAnimate() {
    return visible && !document.hidden && !motion.matches &&
      (step === "scanning" || tilt.some((value, index) => Math.abs(value - pointer[index]) > .002));
  }

  function redraw() {
    if (!shouldAnimate()) {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      previousTime = undefined;
      if (visible && !document.hidden) draw(performance.now());
    } else if (frame === undefined) {
      frame = requestAnimationFrame(loop);
    }
  }

  holder.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse" || motion.matches || !width || !height) return;
    const bounds = holder.getBoundingClientRect();
    pointer = [(event.clientX - bounds.left) / width - .5, (event.clientY - bounds.top) / height - .5];
    redraw();
  });
  holder.addEventListener("pointerleave", () => {
    pointer = [0, 0];
    redraw();
  });
  new ResizeObserver(resize).observe(holder);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    redraw();
  }).observe(holder);
  motion.addEventListener("change", redraw);
  document.addEventListener("visibilitychange", redraw);
  resize();

  return (nextStep) => {
    step = nextStep;
    previousTime = undefined;
    redraw();
  };
}
