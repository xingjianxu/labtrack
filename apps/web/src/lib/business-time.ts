// Only instants cross a time-zone boundary. Date and year-month strings stay as supplied.
const options: Intl.DateTimeFormatOptions = {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
};

const beijing = new Intl.DateTimeFormat("zh-CN", options);
const exact = new Intl.DateTimeFormat("zh-CN", {
  ...options, second: "2-digit",
});

export function beijingTime(value: string, seconds = false) {
  return (seconds ? exact : beijing).format(new Date(value)).replaceAll("/", "-");
}

export function beijingDate(value: string) {
  return beijingTime(value).slice(0, 10);
}
