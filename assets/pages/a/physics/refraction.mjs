import { arrow, backdrop, colors, controlChanges, degrees, dot, experimentCanvas, get, label, lightPulse, line, number, pointerPosition, radians, simulationClock, write } from './workbench.mjs';
import { fresnelReflectance, refraction } from './models.mjs';

function values() {
    const angle = radians(number('angle'));
    const n1 = Number(get('source').value);
    const n2 = Number(get('target').value);
    const reflectance = fresnelReflectance(angle, n1, n2);
    const mode = get('polarization').value;
    const reflected = mode === 'average' ? (reflectance.s + reflectance.p) / 2 : reflectance[mode];
    return { ...refraction(angle, n1, n2), reflected, n1, n2, angle };
}

const { paint } = experimentCanvas((ctx, width, height) => {
    const { transmittedAngle, reflected, n1, n2, angle } = values();
    const cx = width / 2;
    const cy = height / 2;
    backdrop(ctx, width, height);
    ctx.fillStyle = '#31526955';
    ctx.fillRect(0, cy, width, cy);
    line(ctx, 0, cy, width, cy, colors.muted, 2);
    ctx.setLineDash([7, 8]);
    line(ctx, cx, 30, cx, height - 30, colors.muted);
    ctx.setLineDash([]);
    label(ctx, get('source').selectedOptions[0].textContent, 20, 34);
    label(ctx, get('target').selectedOptions[0].textContent, 20, height - 21);
    const sourceX = cx - 180 * Math.sin(angle);
    const sourceY = cy - 180 * Math.cos(angle);
    arrow(ctx, sourceX, sourceY, cx, cy, colors.amber, 3);
    lightPulse(ctx, sourceX, sourceY, cx, cy, travel / n1, colors.amber);
    if (reflected > .0001) {
        arrow(ctx, cx, cy, cx + 180 * Math.sin(angle), cy - 180 * Math.cos(angle), colors.blue, 1 + 5 * reflected);
        if (reflected > .02) lightPulse(ctx, cx, cy, cx + 180 * Math.sin(angle), cy - 180 * Math.cos(angle), travel / n1 - 180, colors.blue);
    }
    if (transmittedAngle !== null) {
        arrow(ctx, cx, cy, cx + 180 * Math.sin(transmittedAngle), cy + 180 * Math.cos(transmittedAngle), colors.mint, 1 + 5 * (1 - reflected));
        if (reflected < .98) lightPulse(ctx, cx, cy, cx + 180 * Math.sin(transmittedAngle), cy + 180 * Math.cos(transmittedAngle), (travel - 180 * n1) / n2, colors.mint, 48 * n1 / n2);
    } else {
        label(ctx, '发生全反射', width - 20, height - 21, colors.amber, 'right');
    }
    if (angle > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, 38, -Math.PI / 2 - angle, -Math.PI / 2);
        ctx.strokeStyle = colors.amber;
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }
    dot(ctx, cx, cy, 4, colors.text);
});
let travel = 0;

const plotInset = { start:68, end:32, top:23, bottom:40 };
const plot = experimentCanvas((ctx, width, height) => {
    const { n1, n2 } = values();
    const { start, end, top, bottom } = plotInset;
    const plotWidth = width - start - end;
    const plotHeight = height - top - bottom;
    const x = angle => start + angle / 90 * plotWidth;
    const y = ratio => top + (1 - ratio) * plotHeight;
    backdrop(ctx, width, height, false);
    for (const fraction of [0, .5, 1]) {
        line(ctx, start, y(fraction), width - end, y(fraction), colors.muted);
        label(ctx, `${Math.round(fraction * 100)}%`, start - 10, y(fraction) + 5, colors.text, 'right');
    }
    for (const tick of [0, 30, 60, 90]) label(ctx, `${tick}°`, x(tick), height - 11, colors.text, 'center');
    for (const [key, ink] of [['s', colors.mint], ['p', colors.amber]]) {
        ctx.beginPath();
        for (let angle = 0; angle <= 90; angle += .25) {
            const reflectance = fresnelReflectance(radians(angle), n1, n2)[key];
            if (angle === 0) ctx.moveTo(x(angle), y(reflectance));
            else ctx.lineTo(x(angle), y(reflectance));
        }
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        const angle = number('angle');
        dot(ctx, x(angle), y(fresnelReflectance(radians(angle), n1, n2)[key]), 4, ink);
    }
    ctx.setLineDash([4, 5]);
    line(ctx, x(number('angle')), top, x(number('angle')), height - bottom, colors.text);
    ctx.setLineDash([]);
}, 'refractionPlot');

function render() {
    const { transmittedAngle, criticalAngle, speedRatio, reflected, n1, n2 } = values();
    write('angle-output', number('angle') + '°');
    write('transmitted', transmittedAngle === null ? '全反射' : degrees(transmittedAngle).toFixed(1) + '°');
    write('critical', criticalAngle === null ? '无' : degrees(criticalAngle).toFixed(1) + '°');
    write('speed-ratio', speedRatio.toFixed(2));
    write('reflectance', (reflected * 100).toFixed(1) + '%');
    write('transmittance', ((1 - reflected) * 100).toFixed(1) + '%');
    get('threshold').disabled = criticalAngle === null;
    get('brewster').disabled = n1 === n2;
    paint();
    plot.paint();
}

get('swap').addEventListener('click', () => {
    const source = get('source');
    const target = get('target');
    [source.value, target.value] = [target.value, source.value];
    render();
});

get('brewster').addEventListener('click', () => {
    const { n1, n2 } = values();
    get('angle').value = degrees(Math.atan(n2 / n1)).toFixed(1);
    get('polarization').value = 'p';
    render();
});

plot.canvas.addEventListener('click', event => {
    const point = pointerPosition(plot.canvas, event, plot.width, plot.height);
    const fraction = (point.x - plotInset.start) / (plot.width - plotInset.start - plotInset.end);
    get('angle').value = Math.min(89, Math.max(0, fraction * 90)).toFixed(1);
    render();
});

get('threshold').addEventListener('click', () => {
    const { criticalAngle } = values();
    if (criticalAngle === null) return;
    const boundary = degrees(criticalAngle);
    get('angle').value = number('angle') > boundary ? Math.floor(boundary) : Math.floor(boundary) + 1;
    render();
});

controlChanges(render);
simulationClock(paint, dt => { travel += 120 * dt; });
render();
