// Frame-sampling helper for video teardown (local analysis only).
// usage:
//   node analyze.mjs <video> <outDir>                 -> metrics.json + contact sheets (hook / all / mid / mid2 / mid3 / shots)
//   node analyze.mjs <video> <outDir> --only=windows  -> only the three 1-fps mid windows (added later for finished videos)
//   node analyze.mjs <video> <outDir> --frame=123.4   -> one full-size still into <outDir>/single/
// options: --tw=480 --th=0 --cols=4 --rows=4 --hookSec=15 --hookStep=0.5 --midSec=30 --nTotal=96 --shotSec=90
//   portrait videos: --th=480 --cols=8 --rows=2
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [video, outDir, ...flags] = process.argv.slice(2);
const opt = { tw: 480, th: 0, cols: 4, rows: 4, hookSec: 15, hookStep: 0.5, midSec: 30, nTotal: 96, shotSec: 90 };
for (const f of flags) { const [k, v] = f.replace(/^--/, '').split('='); opt[k] = v === undefined ? true : isNaN(+v) ? v : +v; }
fs.mkdirSync(outDir, { recursive: true });

const FONT = "fontfile='C\\:/Windows/Fonts/arial.ttf'";
const stamp = (off) => `drawtext=${FONT}:text='%{pts\\:hms\\:${off}}':x=6:y=6:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4`;
const run = (args, extra = {}) => spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, ...extra });

function probe(file) {
  const r = run(['-i', file]);
  const e = r.stderr || '';
  const d = e.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  const v = e.match(/Video:.*?(\d{2,5})x(\d{2,5})/);
  return { duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : NaN, width: v ? +v[1] : 0, height: v ? +v[2] : 0 };
}

if (opt.frame !== undefined) {
  const t = +opt.frame;
  const dir = path.join(outDir, 'single'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `f_${String(t).replace('.', '_')}.jpg`);
  run(['-loglevel', 'error', '-ss', String(t), '-i', video, '-frames:v', '1', '-vf', stamp(t), '-q:v', '3', out]);
  console.log(out);
  process.exit(0);
}

const info = probe(video);
// --duration=<sec> overrides the container's nominal duration when the analysis copy is shorter than it claims (truncated file)
const nominalDuration = info.duration;
if (opt.duration) info.duration = +opt.duration;
const scaleF = opt.th ? `scale=-2:${opt.th}` : `scale=${opt.tw}:-2`;
const tile = `,tile=${opt.cols}x${opt.rows}:padding=4:margin=4:color=white`;
const { cols, rows } = opt; const perSheet = cols * rows;

function windowSheets({ prefix, start, span, step }) {
  const n = Math.max(1, Math.round(span / step));
  const sheets = Math.ceil(n / perSheet);
  // --trim: decode from the start and cut inside the filter graph (slower, but survives a damaged block near the seek target)
  const [seek, cut] = opt.trim ? [[], `trim=start=${start}:end=${start + span + step},setpts=PTS-STARTPTS,`] : [['-ss', String(start)], []];
  const r = run([...seek, '-loglevel', 'error', '-i', video, '-t', String(span + step), '-vf', `${cut}fps=1/${step},${scaleF},${stamp(start)}${tile}`, '-fps_mode', 'passthrough', '-q:v', '4', path.join(outDir, `${prefix}_%02d.jpg`)]);
  if (r.status !== 0) console.error(`[windowSheets ${prefix}] ffmpeg failed: ${(r.stderr || '').split('\n').filter(Boolean).slice(-3).join(' | ')}`);
  return sheets;
}

const onlyWindows = opt.only === 'windows';
const made = {};

// 1-fps windows: 30% / 55% / 80% through the video, 30 s each — where short graphic inserts show up
made.mid = windowSheets({ prefix: 'mid', start: +(info.duration * 0.3).toFixed(2), span: Math.min(opt.midSec, info.duration * 0.2), step: 1 });
made.mid2 = windowSheets({ prefix: 'mid2', start: +(info.duration * 0.55).toFixed(2), span: Math.min(opt.midSec, info.duration * 0.2), step: 1 });
made.mid3 = windowSheets({ prefix: 'mid3', start: +(info.duration * 0.8).toFixed(2), span: Math.min(opt.midSec, info.duration * 0.18), step: 1 });

if (!onlyWindows) {
  // ---- shot-change detection (decimated to 320px wide; scores are for relative use) ----
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', video, '-an', '-vf', "scale=320:-2,select='gt(scene,0.06)',metadata=print:file=-", '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const out = r.stdout || '';
  const times = [...out.matchAll(/pts_time:([\d.]+)/g)].map((m) => +m[1]);
  const scores = [...out.matchAll(/lavfi\.scene_score=([\d.]+)/g)].map((m) => +m[1]);
  const changes = times.map((t, i) => ({ t, s: scores[i] ?? 0 }));
  const per = (list) => ({ count: list.length, per_min: info.duration ? +(list.length / (info.duration / 60)).toFixed(1) : null, avg_shot_sec: list.length ? +(info.duration / (list.length + 1)).toFixed(2) : null });
  const hard = changes.filter((c) => c.s >= 0.3);
  const soft = changes.filter((c) => c.s >= 0.12);
  const bins = new Array(Math.ceil(info.duration / 15)).fill(0);
  for (const c of hard) bins[Math.min(bins.length - 1, Math.floor(c.t / 15))]++;

  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify({
    file: path.basename(video), duration_sec: +info.duration.toFixed(2), width: info.width, height: info.height,
    ...(opt.duration ? { nominal_duration_sec: +nominalDuration.toFixed(2), coverage_note: `analysis copy is truncated: figures cover the first ${Math.round(info.duration)} s of a ${Math.round(nominalDuration)} s video` } : {}),
    hard_cuts: per(hard), any_changes: per(soft),
    hard_cut_times: hard.map((c) => +c.t.toFixed(2)),
    hard_cuts_per_15s: bins,
    note: 'scene score on 320px-wide decode; hard>=0.3 counts jump cuts and hard cuts, 0.12-0.3 counts zooms, big motion and soft transitions. Figures are estimates for rhythm comparison, not frame-accurate edit lists.',
  }, null, 1));

  made.hook = windowSheets({ prefix: 'hook', start: 0, span: opt.hookSec, step: opt.hookStep });
  made.all = windowSheets({ prefix: 'all', start: 0, span: info.duration, step: info.duration / opt.nTotal });

  // shot-based sheets: first frame after each hard cut within the opening window
  const shotTimes = [0, ...hard.map((c) => c.t).filter((t) => t <= opt.shotSec)].slice(0, perSheet * 4);
  if (shotTimes.length > 1) {
    const expr = shotTimes.map((t) => `between(t,${(t + 0.05).toFixed(3)},${(t + 0.12).toFixed(3)})`).join('+');
    run(['-loglevel', 'error', '-i', video, '-t', String(opt.shotSec + 1), '-vf', `select='${expr}',${scaleF},${stamp(0)}${tile}`, '-fps_mode', 'passthrough', '-q:v', '4', path.join(outDir, 'shots_%02d.jpg')]);
    made.shots = Math.ceil(shotTimes.length / perSheet);
    fs.writeFileSync(path.join(outDir, 'shot_times.json'), JSON.stringify(shotTimes.map((t) => +t.toFixed(2))));
  }
  console.log(JSON.stringify({ duration: info.duration.toFixed(1), size: `${info.width}x${info.height}`, hard_cuts: per(hard), any_changes: per(soft), sheets: made, bins: bins.join(' ') }));
} else {
  console.log(JSON.stringify({ duration: info.duration.toFixed(1), sheets: made }));
}
