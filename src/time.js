// Время в часовом поясе проекта без внешних библиотек.

// Смещение пояса (мс) в момент utcMs.
function offsetMs(tz, utcMs) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// «2026-12-22 18:00» в поясе tz → Date. null, если строка не разобралась.
export function parseLocal(str, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(String(str).trim());
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let utc = naive - offsetMs(tz, naive);
  utc = naive - offsetMs(tz, utc); // уточнение у перехода на летнее время
  return new Date(utc);
}

export function formatLocal(date, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

// Ближайшие кандидаты слотов (ЧЧ:ММ) начиная с даты after, на days дней вперёд.
export function slotCandidates(slots, tz, after, days = 30) {
  const out = [];
  const today = formatLocal(after, tz).slice(0, 10);
  const [y, mo, d] = today.split("-").map(Number);
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.UTC(y, mo - 1, d + i));
    const ds = day.toISOString().slice(0, 10);
    for (const s of [].concat(slots).sort()) {
      const [h, mi] = String(s).split(":");
      const t = parseLocal(`${ds} ${h.padStart(2, "0")}:${mi}`, tz);
      if (t > after) out.push(t);
    }
  }
  return out;
}
