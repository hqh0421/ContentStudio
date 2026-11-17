/**
 * 统一时间戳（0.4.10）：系统时间统一北京时间东八区。
 * 容器已设 TZ=Asia/Shanghai + tzdata，本地 Date 方法与 SQLite 'localtime' 都是北京时区；
 * toISOString() 永远是 UTC，禁止用于落库/展示的用户时间戳——一律走这里。
 */
const p = n => String(n).padStart(2, '0');

/** 当前时刻："YYYY-MM-DD HH:MM:SS"（北京时区） */
export function nowStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 任意 Date → "YYYY-MM-DD HH:MM:SS"（北京时区） */
export function localStamp(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 微信 unix 秒 → "YYYY-MM-DD HH:MM:SS"（北京时区）；早于 08:00 的刊出用 UTC 转换会错一天 */
export function epochStamp(seconds) {
  if (!seconds) return null;
  return localStamp(new Date(Number(seconds) * 1000));
}
